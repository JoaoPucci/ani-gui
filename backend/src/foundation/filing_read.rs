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

#[path = "filing_owners.rs"]
mod owners;
#[cfg(test)]
use owners::owners_kept_secs;
use owners::{owners, Owners};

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
/// row, with every other part the read found filed there, by Kitsu id,
/// whatever the filing says of them. `None` when a read did not
/// answer: the Kitsu entries filed on the entry
/// ([`owners`]), or the entry's total, which some witness did not
/// answer for and none settled (or there was no witness to ask).
/// Kitsu's pages not holding every mapping leaves the set unknown, and
/// the entry unexplained.
///
/// A show alone on its entry is filed without asking any site. How
/// far the entry goes is each source's to find.
pub(super) async fn read(
    reading: &Reading<'_>,
    ours: &KitsuAnimeRef,
    mal: u32,
) -> Option<(Kept, Vec<String>)> {
    let Owners { owners, complete } = owners(reading, &ours.id, mal).await?;
    let named: Vec<String> = owners
        .iter()
        .filter(|a| a.id != ours.id)
        .map(|a| a.id.clone())
        .collect();
    let kept = if complete {
        let others = owners.into_iter().filter(|a| a.id != ours.id);
        let sharing = std::iter::once(kitsu_show_of(ours)).chain(others).collect();
        filed(reading, ours, mal, sharing).await?
    } else {
        Kept::Unexplained
    };
    Some((kept, named))
}

/// The filing of `ours` on MyAnimeList entry `mal` among every Kitsu
/// entry filed there, `sharing`, `ours` first. `None` when the entry's
/// total was not answered for.
async fn filed(
    reading: &Reading<'_>,
    ours: &KitsuAnimeRef,
    mal: u32,
    sharing: Vec<KitsuShow>,
) -> Option<Kept> {
    if sharing.iter().all(|k| k.id == ours.id) {
        return Some(Kept::Alone);
    }
    let Some(sum) = sum_of(&sharing) else {
        return Some(Kept::Unexplained);
    };
    let parts: Vec<String> = sharing
        .iter()
        .filter(|k| k.id != ours.id)
        .map(|k| k.id.clone())
        .collect();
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
            parts,
        },
        None => Kept::Unexplained,
    })
}

#[cfg(test)]
#[path = "filing_prop_test.rs"]
mod prop_tests;
