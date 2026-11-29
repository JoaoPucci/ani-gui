//! How a placed show is listed and which plays it takes: its count,
//! its episodes as the map files them, and whether a play's episode is
//! one of them — split from `place.rs` so each file stays inside the
//! complexity ratchet's per-file bar.

use crate::account::episode_map::{EpisodeMap, Target};
use crate::scraper::direct::{pack, DirectShow};
use crate::scraper::provider::EpisodeRef;

/// Whether `show`'s listing reaches episode `upto`, when a play names
/// one. An episode past the count is none the hosts confirmed the
/// entry for — one aired since the count was read, an extra filed after
/// the last, or, for a show whose later episodes are the next
/// MyAnimeList entry's, another entry's — so that walk goes without the
/// direct route, and the show stays placed for the episodes it counts.
pub(crate) fn counts_up_to(show: &DirectShow, upto: Option<u32>) -> bool {
    upto.is_none_or(|n| usize::try_from(n).is_ok_and(|n| n <= show.listing.len()))
}

/// How many episodes the direct route lists. A show on air (AniList
/// schedules its next episode) lists what has aired, held to Kitsu's
/// count when Kitsu has one. Any other show lists Kitsu's count, and
/// AniList's only where Kitsu has none: AniList can file a long show as
/// several entries (Ranma ½'s 161 episodes, an 18-episode entry there),
/// and its count is then one part's. Neither known, or none aired,
/// lists nothing, and the show is not placed: a wrong count would be a
/// cap the strips grey episodes by.
#[must_use]
pub fn episode_cap(aired: Option<u32>, on_air: bool, kitsu: Option<u32>) -> Option<u32> {
    let kitsu = kitsu.filter(|n| *n > 0);
    let cap = match (aired, kitsu) {
        (Some(aired), Some(count)) if on_air => aired.min(count),
        (_, Some(count)) => count,
        (Some(aired), None) => aired,
        (None, None) => return None,
    };
    (cap > 0).then_some(cap)
}

/// Kitsu's episodes `1..=cap` as the direct route lists them: each
/// numbered as Kitsu numbers it, its id the MyAnimeList entry and
/// episode the map files it under ([`pack`]) — the entry Kitsu maps the
/// show to and the same number, where the map leaves it as it is.
#[must_use]
pub fn listing(mal: u32, map: &EpisodeMap, cap: u32) -> Vec<EpisodeRef> {
    (1..=cap)
        .map(|k| {
            let (entry, episode) = match map.target(k) {
                Target::Identity => (mal, k),
                Target::Mapped(write) => (write.entry, write.progress),
            };
            EpisodeRef {
                id: pack(entry, episode),
                number: k,
                number2: None,
                former_tag: None,
                title: None,
            }
        })
        .collect()
}
