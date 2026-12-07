//! A show's filing on its MyAnimeList entry, read afresh. Split from
//! `filing.rs` so each file stays inside the complexity ratchet's
//! per-file bar.

use crate::account::episode_map::{EpisodeMap, Evidence, KitsuShow, Shape, TrackerShow};
use crate::meta::kitsu::KitsuAnimeRef;

use super::super::witness::{total, Total};
use super::{Kept, Reading};

/// A Kitsu entry as the episode map's rule reads it.
fn kitsu_show_of(anime: &KitsuAnimeRef) -> KitsuShow {
    KitsuShow {
        id: anime.id.clone(),
        episodes: anime.episode_count,
        start: anime.start_date.clone(),
        end: anime.end_date.clone(),
    }
}

/// Every Kitsu entry filed on MyAnimeList entry `mal`, `ours` first:
/// those the tracker episode map's ownership test says own it
/// ([`crate::commands::tracker_map::owners_of_mal_entry`]), mapped to
/// it on Kitsu by its id or by an AniList media recording it, and
/// whose own id resolution lands there. `Some(None)` when Kitsu's
/// pages did not hold every mapping, which leaves the set unknown.
/// `None` for a read that failed.
async fn sharing(
    reading: &Reading<'_>,
    ours: &KitsuAnimeRef,
    mal: u32,
) -> Option<Option<Vec<KitsuShow>>> {
    let (owners, complete) =
        crate::commands::tracker_map::owners_of_mal_entry(reading.state, mal, reading.anilist)
            .await
            .inspect_err(|error| {
                tracing::debug!(
                    mal,
                    ?error,
                    "foundation: the Kitsu entries filed on the entry were not read"
                );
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

/// How many episodes the entries in `sharing` have between them.
/// `None` when one of them has no count, or they overflow a number.
pub(super) fn sum_of(sharing: &[KitsuShow]) -> Option<u32> {
    sharing.iter().try_fold(0u32, |sum, k| {
        k.episodes
            .filter(|n| *n > 0)
            .and_then(|n| sum.checked_add(n))
    })
}

/// The show's place on a shared entry as `map` files it: how many of
/// the entry's episodes come before its first, and how many are its
/// own. `None` unless the map is the shared-entry rule's, filing the
/// whole show, from its first episode, on entry `mal` and nowhere
/// else.
pub(super) fn place_on(map: &EpisodeMap, mal: u32) -> Option<(u32, u32)> {
    let [segment] = map.segments.as_slice() else {
        return None;
    };
    let whole = map.shape == Shape::SharedEntry
        && segment.entry == mal
        && segment.kitsu_from == 1
        && segment.extras_after.is_empty();
    whole.then_some((segment.lead, segment.kitsu_to))
}

/// The filing of `ours` on MyAnimeList entry `mal`, past its kept
/// row. `None` when a read did not answer: the Kitsu entries filed on
/// the entry, or the entry's total, which some witness did not answer
/// for and none settled (or there was no witness to ask).
///
/// A show alone on its entry is filed without asking any site. How
/// far the entry goes is each source's to find.
pub(super) async fn read(reading: &Reading<'_>, ours: &KitsuAnimeRef, mal: u32) -> Option<Kept> {
    let Some(sharing) = sharing(reading, ours, mal).await? else {
        return Some(Kept::Unexplained);
    };
    if sharing.iter().all(|k| k.id == ours.id) {
        return Some(Kept::Alone);
    }
    let Some(sum) = sum_of(&sharing) else {
        return Some(Kept::Unexplained);
    };
    let witness = match total(reading.cx, reading.witnesses, mal, sum).await {
        Total::Exactly(witness) => witness,
        Total::More | Total::Unconfirmed => return Some(Kept::Unexplained),
        Total::Unanswered => return None,
    };
    let map = crate::account::episode_map_rules::map_show(&Evidence {
        kitsu: kitsu_show_of(ours),
        entry: TrackerShow {
            id: mal,
            episodes: Some(sum),
            ..TrackerShow::default()
        },
        sharing,
        ..Evidence::default()
    });
    Some(match place_on(&map, mal) {
        Some((lead, count)) => Kept::Shared {
            lead,
            count,
            total: sum,
            witness: witness.label().to_string(),
        },
        None => Kept::Unexplained,
    })
}

#[cfg(test)]
#[path = "filing_prop_test.rs"]
mod prop_tests;
