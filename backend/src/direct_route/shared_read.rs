//! The reads behind a show's filing on its entry: whether the show is
//! alone there, the Kitsu entries filed on a shared one, and its total
//! as the hosts answer it — split from
//! `shared.rs` so each file stays inside the complexity ratchet's
//! per-file bar.

use super::{kitsu_show_of, Kept};
use crate::account::episode_map::{Evidence, KitsuShow, Shape, TrackerShow};
use crate::app::AppState;
use crate::meta::kitsu::KitsuAnimeRef;
use crate::scraper::direct::{pack, DirectShow};
use crate::scraper::gate::ScrapePriority;
use crate::scraper::provider::ProviderId;

/// [`map_for`] past its kept row.
pub(super) async fn read_map(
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

/// Every Kitsu entry filed on MyAnimeList entry `mal`, `ours` first:
/// those the tracker episode map's ownership test says own it
/// ([`crate::commands::tracker_map::owners_of_mal_entry`]) — mapped to
/// it on Kitsu by its id, or by an AniList media recording it, and
/// whose own id resolution lands there — or `Some(None)` when Kitsu's
/// pages did not hold every mapping, which leaves the set unknown.
/// `None` for a read that failed.
pub(super) async fn sharing(
    state: &AppState,
    ours: &KitsuAnimeRef,
    mal: u32,
    anilist: Option<&str>,
) -> Option<Option<Vec<KitsuShow>>> {
    let (owners, complete) = crate::commands::tracker_map::owners_of_mal_entry(state, mal, anilist)
        .await
        .inspect_err(|error| {
            tracing::debug!(
                mal,
                ?error,
                "direct route: the Kitsu entries filed on the entry were not read"
            )
        })
        .ok()?;
    if !complete {
        return Some(None);
    }
    let others = owners.iter().filter(|a| a.id != ours.id).map(kitsu_show_of);
    Some(Some(
        std::iter::once(kitsu_show_of(ours)).chain(others).collect(),
    ))
}

/// The entry's total as the hosts answer it: `Some(Some(sum))` when
/// they carry episode `sum` in sub and not `sum + 1`, `Some(None)` when
/// they answer otherwise, `None` when they did not answer.
pub(super) async fn hosts_total(
    state: &AppState,
    mal: u32,
    sum: u32,
    priority: ScrapePriority,
) -> Option<Option<u32>> {
    let next = sum.checked_add(1)?;
    let carried = ask_hosts(state, mal, &[sum, next], priority).await?;
    Some((carried == [true, false]).then_some(sum))
}

/// The episode the hosts confirm a show alone on its entry as far as:
/// `at` when they carry it in sub, or — for a show whose newest episode
/// they may not have yet — the one before it, and `Some(None)` when they
/// carry neither: what says the show numbers as the entry does, that
/// far. A Kitsu show that spans a chain of MyAnimeList entries runs
/// past the first entry's last, and its last episodes are not the
/// entry's. `None` when the hosts did not answer.
pub(super) async fn hosts_carry(
    state: &AppState,
    mal: u32,
    at: u32,
    priority: ScrapePriority,
) -> Option<Option<u32>> {
    if ask_hosts(state, mal, &[at], priority).await? == [true] {
        return Some(Some(at));
    }
    let Some(before) = at.checked_sub(1).filter(|n| *n > 0) else {
        return Some(None);
    };
    Some((ask_hosts(state, mal, &[before], priority).await? == [true]).then_some(before))
}

/// Whether the hosts carry each of the entry's `episodes` in sub, asked
/// in order through the direct route's client, only while the route's
/// gate admits it, and heard by the gate as any walk's outcome is:
/// these are the route's requests. `None` when they did not answer.
async fn ask_hosts(
    state: &AppState,
    mal: u32,
    episodes: &[u32],
    priority: ScrapePriority,
) -> Option<Vec<bool>> {
    let probe = DirectShow {
        kitsu_id: String::new(),
        title: String::new(),
        listing: Vec::new(),
    };
    let gate = state.providers.gate(ProviderId::Megaplay);
    if gate.is_refusing() {
        return None;
    }
    let client =
        crate::commands::providers::client_for(state, ProviderId::Megaplay, priority, Some(&probe))
            .ok()?;
    let answered = async {
        let mut seen = Vec::with_capacity(episodes.len());
        for &ep in episodes {
            seen.push(client.has_mode(pack(mal, ep), "sub").await?);
        }
        Ok(seen)
    }
    .await;
    if let Some(outcome) = super::super::hosts_outcome::heard(&answered) {
        let at = client
            .last_attempt_at()
            .unwrap_or_else(tokio::time::Instant::now);
        gate.record(outcome, at);
    }
    answered.ok()
}
