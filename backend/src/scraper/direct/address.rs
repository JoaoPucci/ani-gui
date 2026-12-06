//! Where megaplay and zokoanime serve an episode by number: the
//! origin of each, and the page under it for a MyAnimeList entry, an
//! episode and an audio mode.

use crate::error::{AniError, Result};

/// megaplay.buzz's origin.
pub const MEGAPLAY_BASE: &str = "https://megaplay.buzz";

/// zokoanime.video's origin.
pub const ZOKOANIME_BASE: &str = "https://zokoanime.video";

/// The page `base` serves entry `mal`'s episode `episode` at in
/// `mode`: `/stream/mal/<mal>/<episode>/<sub|dub>`, the shape both
/// sites answer. `base` is an origin written with no trailing slash.
///
/// # Errors
/// [`AniError::ParseFailed`] for a mode the sites have no address for:
/// only `sub` and `dub` are asked, and anything else would be read as
/// the site answering absence.
pub fn page_url(base: &str, mal: u32, episode: u32, mode: &str) -> Result<String> {
    if !matches!(mode, "sub" | "dub") {
        return Err(AniError::ParseFailed {
            detail: format!("megaplay and zokoanime serve no address for audio mode {mode:?}"),
        });
    }
    Ok(format!("{base}/stream/mal/{mal}/{episode}/{mode}"))
}

#[cfg(test)]
#[path = "address_prop_test.rs"]
mod prop_tests;
