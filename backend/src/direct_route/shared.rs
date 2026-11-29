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

impl Kept {
    /// The map the row gives for a show confirmed at `confirm_at`, or
    /// `Some(None)` — not placed; `None` when the row does not reach
    /// that far: a show alone on its entry confirmed at an earlier
    /// episode, which an airing show spanning a chain of entries can
    /// run past.
    fn for_episode(self, confirm_at: u32) -> Option<Option<EpisodeMap>> {
        match self {
            Kept::Map(map) => Some(Some(map)),
            Kept::Alone(through) if confirm_at <= through => {
                Some(Some(EpisodeMap::identity(Identity::CountUnknown)))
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

/// The map filing `ours`'s episodes on MyAnimeList entry `mal`: as they
/// are when no other Kitsu entry shares the entry and the hosts carry
/// its episode `confirm_at` (the show's last, or its newest aired) there
/// ([`hosts_carry`]), the shared entry's placement when the rule
/// explains it, and `Some(None)` — not placed — when it does not. A
/// show kept as alone is asked again once `confirm_at` runs past the
/// episode it was confirmed at. A read that fails is `None` and kept
/// nowhere.
pub(super) async fn map_for(
    state: &AppState,
    ours: &KitsuAnimeRef,
    mal: u32,
    confirm_at: u32,
    priority: ScrapePriority,
    anilist: Option<&str>,
) -> Option<Option<EpisodeMap>> {
    if let Ok(Some(body)) = meta_cache_get(&state.cache_pool, &key(&ours.id, mal)) {
        let kept = serde_json::from_str::<Kept>(&body).ok();
        if let Some(map) = kept.and_then(|kept| kept.for_episode(confirm_at)) {
            return Some(map);
        }
    }
    let kept = read_map(state, ours, mal, confirm_at, priority, anilist).await?;
    keep(state, &ours.id, mal, &kept);
    kept.for_episode(confirm_at)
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
        // The entry is the show's alone: its episodes are the entry's,
        // once the hosts carry the show's last on it — a Kitsu show
        // that spans a chain of entries runs past the first's last.
        return Some(if hosts_carry(state, mal, confirm_at, priority).await? {
            Kept::Alone(confirm_at)
        } else {
            Kept::Unexplained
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
