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
//! is at hand and dated later than today, or it was the last episode
//! Kitsu listed when the last page of its list was read, or it is
//! Kitsu's count. An episode after it with no
//! date is not such a sign: a date nobody entered is not Kitsu
//! saying the episode has not aired.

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
    /// The number of the last episode Kitsu listed when the last
    /// page of its list was read, when the pages at hand show which
    /// page that is ([`super::episodes::Listed::end`]).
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
    let count = evidence.count.filter(|n| *n >= 1);
    if let (true, Some(count)) = (evidence.finished, count) {
        return Ceiling::Count(count);
    }
    dated_hint(evidence)
        .or(evidence.anilist_aired.filter(|n| *n >= 1))
        .map_or(Ceiling::Unknown, Ceiling::Hint)
}

/// The newest episode Kitsu dates today or earlier, when what is at
/// hand shows the aired run ends with it (see the module docs).
fn dated_hint(evidence: &Evidence<'_>) -> Option<u32> {
    let aired = |facts: &&EpisodeFacts| facts.aired_on.is_some_and(|day| day <= evidence.today);
    let newest = evidence
        .episodes
        .iter()
        .filter(aired)
        .map(|facts| facts.number)
        .max()?;
    let airs_later = |facts: &EpisodeFacts| facts.aired_on.is_some_and(|day| day > evidence.today);
    let next_airs_later = newest.checked_add(1).is_some_and(|next| {
        let mut at_hand = evidence.episodes.iter();
        at_hand.any(|facts| facts.number == next && airs_later(facts))
    });
    let ends_here = evidence.list_end == Some(newest) || evidence.count == Some(newest);
    (next_airs_later || ends_here).then_some(newest)
}

/// How far Japan's clock runs ahead of UTC, in seconds.
const JAPAN_AHEAD_SECS: u64 = 9 * 60 * 60;

/// The day it is in Japan at `epoch_secs` seconds past 1970-01-01
/// 00:00 UTC, as days since 1970-01-01. Japan keeps one offset all
/// year, nine hours ahead.
#[must_use]
pub fn today_in_japan(epoch_secs: u64) -> i64 {
    let days = epoch_secs.saturating_add(JAPAN_AHEAD_SECS) / 86_400;
    i64::try_from(days).unwrap_or(i64::MAX)
}

#[cfg(test)]
#[path = "ceiling_test.rs"]
mod tests;

#[cfg(test)]
#[path = "ceiling_prop_test.rs"]
mod prop_tests;
