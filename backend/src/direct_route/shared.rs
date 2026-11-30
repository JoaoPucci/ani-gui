//! Where a show's episodes sit on its MyAnimeList entry, when other
//! Kitsu entries share it: the tracker episode map's rule for Kitsu
//! entries sharing one entry, read with the hosts' own count for the
//! entry's total.
//!
//! MyAnimeList files Attack on Titan's Final Chapters as one entry of
//! two episodes, and Kitsu maps both of its one-episode entries to it,
//! so Part 2's episode 1 is the entry's episode 2. The rule
//! ([`crate::account::episode_map_rules::map_show`]) places each part
//! after the parts before it when the entries sharing the tracker's
//! entry, in airing order, sum exactly to its total. The direct route
//! reads no tracker, so the total is the hosts' answer: the entry has
//! exactly that many episodes when the hosts carry the sum's last and
//! not the one after it. Anything else — parts that do not sum, dates
//! that do not order them, a host that did not answer — leaves the
//! show unplaced, and hianime plays it as it did before.

use crate::account::episode_map::{EpisodeMap, Evidence, Identity, KitsuShow, Shape, TrackerShow};
use crate::app::AppState;
use crate::cache::{meta_cache_get, meta_cache_put};
use crate::meta::kitsu::KitsuAnimeRef;
use crate::scraper::gate::ScrapePriority;

/// What a show's map row keeps: the shared entry's map; that the show
/// is alone on its entry, its episodes the entry's, as far as the
/// episode the hosts confirmed it at; or that its filing was not
/// explained.
#[derive(serde::Serialize, serde::Deserialize)]
enum Kept {
    Map(EpisodeMap),
    Alone(u32),
    Unexplained,
}

/// A show's filing on its entry, and the episode it holds as far as:
/// every one for a shared entry's map, the episode the hosts confirmed
/// for a show alone on its entry.
pub(super) type Filing = (EpisodeMap, u32);

impl Kept {
    /// The filing the row gives for a show asked to be confirmed at
    /// `confirm_at`, or `Some(None)` — not placed; `None` when the row
    /// does not reach that far. A show alone on its entry confirmed at
    /// an earlier episode is served while `confirm_at` is at most the
    /// one after it — the newest, which the hosts may not have yet — and
    /// asked again past that, since an airing show spanning a chain of
    /// entries can run past the first. It is asked again, too, for a
    /// play of an episode past the one it was confirmed at (`want`)
    /// within `confirm_at`: the newest the hosts lacked then, which they
    /// may carry now.
    fn for_episode(self, confirm_at: u32, want: Option<u32>) -> Option<Option<Filing>> {
        match self {
            Kept::Map(map) => Some(Some((map, u32::MAX))),
            Kept::Alone(through)
                if confirm_at <= through.saturating_add(1)
                    && !want.is_some_and(|w| w > through && w <= confirm_at) =>
            {
                Some(Some((
                    EpisodeMap::identity(Identity::CountUnknown),
                    through,
                )))
            }
            Kept::Alone(_) => None,
            Kept::Unexplained => Some(None),
        }
    }
}

fn key(kitsu_id: &str, mal: u32) -> String {
    format!("{}{kitsu_id}:m{mal}", crate::cache::families::DIRECT_MAP)
}

fn keep(state: &AppState, kitsu_id: &str, mal: u32, kept: &Kept) {
    let ttl = match kept {
        Kept::Map(_) | Kept::Alone(_) => crate::cache::ttl::TRACKER_MAP_TTL,
        Kept::Unexplained => crate::cache::ttl::TRACKER_MAP_UNSETTLED_TTL,
    };
    if let Ok(body) = serde_json::to_string(kept) {
        let _ = meta_cache_put(&state.cache_pool, &key(kitsu_id, mal), &body, ttl.as_secs());
    }
}

fn kitsu_show_of(anime: &KitsuAnimeRef) -> KitsuShow {
    KitsuShow {
        id: anime.id.clone(),
        episodes: anime.episode_count,
        start: anime.start_date.clone(),
        end: anime.end_date.clone(),
    }
}

/// The filing of `ours`'s episodes on MyAnimeList entry `mal`: as they
/// are when no other Kitsu entry shares the entry and the hosts carry
/// its episode `confirm_at` (the show's last, or its newest aired), or
/// the one before, there ([`hosts_carry`]) — held as far as the episode
/// they carried — the shared entry's placement when the rule explains
/// it, and `Some(None)` — not placed — when it does not. A show kept as
/// alone is asked again once `confirm_at` runs more than one past the
/// episode it was confirmed at, or a play asks for an episode past it
/// (`want`) ([`Kept::for_episode`]); that ask only ever widens the
/// bound it holds. A read that fails is `None` and kept nowhere.
pub(super) async fn map_for(
    state: &AppState,
    ours: &KitsuAnimeRef,
    mal: u32,
    (confirm_at, want): (u32, Option<u32>),
    priority: ScrapePriority,
    anilist: Option<&str>,
) -> Option<Option<Filing>> {
    // The row a play of the newest asks past, which still holds for
    // every earlier episode.
    let mut held = None;
    if let Ok(Some(body)) = meta_cache_get(&state.cache_pool, &key(&ours.id, mal)) {
        if let Ok(kept) = serde_json::from_str::<Kept>(&body) {
            if let Kept::Alone(through) = kept {
                held = Kept::Alone(through).for_episode(confirm_at, None).flatten();
            }
            if let Some(map) = kept.for_episode(confirm_at, want) {
                return Some(map);
            }
        }
    }
    let kept = read_map(state, ours, mal, confirm_at, priority, anilist).await?;
    // Asking again for the newest only widens the held bound: an answer
    // that falls short of it leaves the row, and the earlier episodes on
    // the route.
    if let Some(filing) = held {
        if !matches!(kept, Kept::Alone(through) if through >= filing.1) {
            return Some(Some(filing));
        }
    }
    keep(state, &ours.id, mal, &kept);
    kept.for_episode(confirm_at, None)
}

/// [`map_for`] past its kept row.
async fn read_map(
    state: &AppState,
    ours: &KitsuAnimeRef,
    mal: u32,
    confirm_at: u32,
    priority: ScrapePriority,
    anilist: Option<&str>,
) -> Option<Kept> {
    let sharing = sharing(state, ours, mal, anilist).await?;
    let Some(sharing) = sharing else {
        return Some(Kept::Unexplained);
    };
    if sharing.iter().all(|k| k.id == ours.id) {
        // The entry is the show's alone: its episodes are the entry's
        // as far as the hosts carry them there — the show's last, or
        // the one before — since a Kitsu show that spans a chain of
        // entries runs past the first's last.
        return Some(match hosts_carry(state, mal, confirm_at, priority).await? {
            Some(through) => Kept::Alone(through),
            None => Kept::Unexplained,
        });
    }
    let sum = sharing.iter().try_fold(0u32, |sum, k| {
        k.episodes
            .filter(|n| *n > 0)
            .and_then(|n| sum.checked_add(n))
    });
    let Some(sum) = sum else {
        return Some(Kept::Unexplained);
    };
    let total = hosts_total(state, mal, sum, priority).await?;
    let map = crate::account::episode_map_rules::map_show(&Evidence {
        kitsu: kitsu_show_of(ours),
        entry: TrackerShow {
            id: mal,
            episodes: total,
            ..TrackerShow::default()
        },
        sharing,
        ..Evidence::default()
    });
    Some(if map.shape == Shape::SharedEntry {
        Kept::Map(map)
    } else {
        Kept::Unexplained
    })
}

/// Keep `kitsu_id` as alone on `mal`, its episodes the entry's, every
/// one of them — the row a placement whose hosts confirmed it leaves,
/// as a test sets it.
#[cfg(test)]
pub(crate) fn keep_alone(state: &AppState, kitsu_id: &str, mal: u32) {
    keep(state, kitsu_id, mal, &Kept::Alone(u32::MAX));
}

#[path = "shared_read.rs"]
mod read;
use read::{hosts_carry, hosts_total, sharing};

#[cfg(test)]
#[path = "shared_prop_test.rs"]
mod prop_tests;
