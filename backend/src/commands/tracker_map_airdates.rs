//! Kitsu's own air dates for an exact chain's segment bounds — the
//! dates that let the chain rule place a segment Kitsu's start and end
//! dates leave out. Split from `tracker_map_evidence.rs` so each file
//! stays inside the CRAP gate's per-file bar.

use std::collections::{BTreeMap, BTreeSet};

use super::*;

/// The episodes a page of Kitsu's episode list holds, as the detail
/// page reads it.
const KITSU_EPISODES_PAGE: u32 = crate::commands::kitsu::EPISODES_PAGE_LIMIT as u32;

/// The air dates Kitsu's episode list gives `numbers`, read from the
/// pages that hold them — through the episode pages' cache, as Kitsu
/// lists them: only the dates are read, so no thumbnail is backfilled.
/// None from a list Kitsu numbers on from an earlier season against
/// `count`, the show's count ([`crate::foundation::episodes::numbered_on`]):
/// its rows are not the episodes of their numbers.
pub(super) async fn kitsu_airdates(
    ask: &MapAsk<'_>,
    kitsu_id: &str,
    count: Option<u32>,
    numbers: &BTreeSet<u32>,
) -> Result<BTreeMap<u32, String>> {
    let places: BTreeSet<u32> = numbers
        .iter()
        .map(|n| (n.saturating_sub(1)) / KITSU_EPISODES_PAGE + 1)
        .collect();
    let mut pages = BTreeMap::new();
    for place in places {
        let kept = crate::commands::kitsu::kitsu_episode_page(ask.state, kitsu_id, place).await?;
        pages.insert(
            place,
            crate::foundation::episodes::Page { kept, served: None },
        );
    }
    let size = usize::from(crate::commands::kitsu::EPISODES_PAGE_LIMIT);
    if crate::foundation::episodes::numbered_on(&pages, size, count) {
        return Ok(BTreeMap::new());
    }
    let rows = pages.into_values().flat_map(|page| page.kept);
    let dated = rows.filter_map(|episode| Some((episode.number?, episode.airdate?)));
    Ok(dated.filter(|(n, _)| numbers.contains(n)).collect())
}
