//! The direct route's addresses: an episode as a MyAnimeList entry and
//! its episode number, packed into the one id the provider seam carries
//! per episode, and the page each host serves it at.

use crate::error::{AniError, Result};

/// megaplay.buzz: asked first, its delivery network having carried
/// the top rendition at real time where zokoanime's has crawled.
pub const MEGAPLAY_BASE: &str = "https://megaplay.buzz";

/// zokoanime.video: asked when megaplay does not serve.
pub const ZOKOANIME_BASE: &str = "https://zokoanime.video";

/// The episode id the walks carry for MyAnimeList entry `mal`'s
/// episode `episode`: the entry in the high 32 bits, the episode in
/// the low. Every pair has its own id and [`unpack`] reads it back.
#[must_use]
pub fn pack(mal: u32, episode: u32) -> u64 {
    (u64::from(mal) << 32) | u64::from(episode)
}

/// The (MyAnimeList entry, episode) an id [`pack`] made names.
#[must_use]
pub fn unpack(id: u64) -> (u32, u32) {
    // Both halves fit by construction: the shift leaves 32 bits, the
    // mask keeps 32.
    let mal = u32::try_from(id >> 32).unwrap_or(u32::MAX);
    let episode = u32::try_from(id & u64::from(u32::MAX)).unwrap_or(u32::MAX);
    (mal, episode)
}

/// The page `base` serves entry `mal`'s episode `episode` at in
/// `mode`: `/stream/mal/<mal>/<episode>/<sub|dub>`, both hosts' shape.
///
/// # Errors
/// [`AniError::ParseFailed`] for a mode the hosts have no address for:
/// only `sub` and `dub` are asked, and anything else would be read as
/// the host answering absence.
pub fn page_url(base: &str, mal: u32, episode: u32, mode: &str) -> Result<String> {
    if !matches!(mode, "sub" | "dub") {
        return Err(AniError::ParseFailed {
            detail: format!("direct route: no address for audio mode {mode:?}"),
        });
    }
    Ok(format!("{base}/stream/mal/{mal}/{episode}/{mode}"))
}

#[cfg(test)]
#[path = "address_prop_test.rs"]
mod prop_tests;
