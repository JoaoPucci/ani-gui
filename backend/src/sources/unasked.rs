//! Shows a play could not ask the sources asked by number for, and
//! why, kept for Diagnostics: the show has no MyAnimeList number, it
//! shares its entry with other shows and nothing explains how, or the
//! episode asked is past this show's part of a shared entry. One row
//! per show, its latest reason; Diagnostics lists the newest
//! [`SHOWN`]. Written only in the video sources' mode, by the play's
//! read of the show ([`crate::offer::play`]), from what that read
//! already found: nothing is asked to write it.

use serde::{Deserialize, Serialize};

use crate::cache::SqlitePool;
use crate::sources::ShowQuery;

/// Why a show was not asked by number.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Why {
    /// It has no MyAnimeList number.
    NoNumber,
    /// It shares its MyAnimeList entry with other shows, and nothing
    /// explains how they share it.
    Unexplained,
    /// The episode asked is past the part of a shared entry that is
    /// this show's.
    OutsideShare,
}

/// One show not asked by number.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Unasked {
    /// The show's Kitsu id.
    pub kitsu_id: String,
    /// Its title, as the play asked for it.
    pub title: String,
    /// Why.
    pub why: Why,
    /// The episode asked, where the reason is the episode's.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub episode: Option<u32>,
    /// When, in seconds since 1970-01-01.
    pub at: u64,
}

/// How many shows Diagnostics lists, newest first.
pub const SHOWN: usize = 20;

/// Why `show`, asked for `episode`, cannot be asked by number: `None`
/// when it can, or nothing is known either way.
#[must_use]
pub fn why(show: &ShowQuery, episode: Option<u32>) -> Option<Why> {
    let _ = (show, episode);
    None
}

/// Keep `unasked`, over what was kept of its show.
pub fn note(pool: &SqlitePool, unasked: &Unasked) {
    let _ = (pool, unasked);
}

/// The shows kept, newest first, at most [`SHOWN`]; a row that cannot
/// be read is left out.
#[must_use]
pub fn kept(pool: &SqlitePool) -> Vec<Unasked> {
    let _ = pool;
    Vec::new()
}

#[cfg(test)]
#[path = "unasked_test.rs"]
mod tests;

#[cfg(test)]
#[path = "unasked_prop_test.rs"]
mod prop_tests;
