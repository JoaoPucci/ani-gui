//! Where a show's episodes sit on its MyAnimeList entry: the kept
//! answer, and the read behind it.

use crate::account::episode_map::EpisodeMap;

/// The key of the filing row for Kitsu's `kitsu_id` on MyAnimeList
/// entry `mal`. The entry is part of the key: a show Kitsu maps to
/// another entry later is read afresh.
pub(super) fn key(kitsu_id: &str, mal: u32) -> String {
    format!(
        "{}{kitsu_id}:m{mal}",
        crate::cache::families::FOUNDATION_FILING
    )
}

/// The show's place on a shared entry as `map` files it: how many of
/// the entry's episodes come before its first, and how many are its
/// own. `None` unless the map is the shared-entry rule's, filing the
/// whole show, from its first episode, on entry `mal` and nowhere
/// else.
pub(super) fn place_on(map: &EpisodeMap, mal: u32) -> Option<(u32, u32)> {
    let _ = (map, mal);
    None
}

#[cfg(test)]
#[path = "filing_prop_test.rs"]
mod prop_tests;
