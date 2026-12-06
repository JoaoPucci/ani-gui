//! How far a survey of a show is asked to look.
//!
//! A finished show has a count, and that is the ceiling. A show on
//! air has none that can be trusted to the episode, so a survey is
//! given a hint, taken from the first of these that is at hand:
//!
//! 1. Kitsu's own air dates: the newest episode dated today or
//!    earlier, in Japan's day, since that is where a broadcast day
//!    starts and Kitsu's date carries no time.
//! 2. AniList's count of episodes aired.
//! 3. Nothing, and the source is asked upward from what it is
//!    already known to hold.
//!
//! A hint is only ever where to start looking. A source may hold
//! more or fewer, and the hint is not held down to Kitsu's count.
//!
//! Kitsu's dates are used only when what is at hand shows where the
//! aired run ends. The app holds a show's episodes in pages of
//! twenty, and holds only the pages somebody opened. With the first
//! page of a show of a thousand episodes at hand, the newest dated
//! episode is the twentieth, and that says nothing about the show.
//! So the newest aired episode counts only when the episode after it
//! is at hand too (and has not aired), or it is the last episode
//! Kitsu lists, or it is Kitsu's count.

use crate::sources::{Ceiling, EpisodeFacts};

/// What the ceiling is worked out from. Everything here is already
/// at hand: nothing is asked for.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Evidence<'a> {
    /// Whether Kitsu says the show has finished.
    pub finished: bool,
    /// How many episodes Kitsu gives the show, when it gives a count.
    pub count: Option<u32>,
    /// Kitsu's facts of the episodes whose records are at hand.
    pub episodes: &'a [EpisodeFacts],
    /// The number of the last episode Kitsu lists, when the end of
    /// its list is at hand.
    pub list_end: Option<u32>,
    /// How many episodes AniList says have aired, when its answer is
    /// at hand.
    pub anilist_aired: Option<u32>,
    /// Today in Japan, as days since 1970-01-01
    /// ([`today_in_japan`]).
    pub today: i64,
}

/// How far a survey of the show is asked to look.
#[must_use]
pub fn ceiling(evidence: &Evidence<'_>) -> Ceiling {
    let _ = evidence;
    Ceiling::Unknown
}

/// The day it is in Japan at `epoch_secs` seconds past 1970-01-01
/// 00:00 UTC, as days since 1970-01-01. Japan keeps one offset all
/// year, nine hours ahead.
#[must_use]
pub fn today_in_japan(epoch_secs: u64) -> i64 {
    let _ = epoch_secs;
    0
}

#[cfg(test)]
#[path = "ceiling_test.rs"]
mod tests;

#[cfg(test)]
#[path = "ceiling_prop_test.rs"]
mod prop_tests;
