//! How far a source was seen carrying a show in one audio: its reach.
//!
//! A show's count says what it has, not what a source plays: a source
//! gets an episode later than it airs, and a dub later still. The
//! reach is the highest whole episode a source was seen with, in the
//! show's own numbering, kept per source, show and audio, with the
//! ceiling the last walk that ran to its end was asked up to, and
//! when. It only widens: a source that carried an episode and misses
//! it once has not lost it.
//!
//! Lifted from the direct route's reach, with the ceiling made
//! optional for a show on air that nothing gives a count for.

use serde::{Deserialize, Serialize};

use crate::sources::Ceiling;

/// How long a walk that ran to its end answers for what it did not
/// see, before a viewer's read asks the source again: the floor an
/// availability row's own window is never cut below.
pub const REASK_SECS: u64 = crate::commands::availability_ttl::FLOOR_SECS;

/// A source's reach for a show in one audio, as kept.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Reach {
    /// The highest whole episode, in the show's numbering, the source
    /// was seen with; 0 for none.
    pub through: u32,
    /// The ceiling the source was last asked up to by a walk that ran
    /// to its end: the ceiling's count, or with none the episode the
    /// walk ended at; 0 when no walk did.
    #[serde(default)]
    pub asked_to: u32,
    /// When that walk ended, in seconds since 1970-01-01; 0 when none
    /// did.
    #[serde(default)]
    pub asked_at: u64,
}

impl Reach {
    /// Whether a walk ran to its end within [`REASK_SECS`] before
    /// `now`.
    fn recent(self, now: u64) -> bool {
        self.asked_at != 0 && self.asked_at <= now && now - self.asked_at < REASK_SECS
    }

    /// Whether the reach covers `count`: the source was seen with
    /// every episode up to it, and nothing is left to ask.
    #[must_use]
    pub const fn covers(self, count: u32) -> bool {
        self.through >= count
    }

    /// Whether the reach answers a walk up to `count` (`None` for no
    /// ceiling) without the source being asked again: it covers the
    /// count, or a walk asked up to it within the hour, and what the
    /// source lacks was heard then.
    #[must_use]
    pub fn answers(self, count: Option<u32>, now: u64) -> bool {
        match count {
            Some(count) => self.covers(count) || (self.asked_to >= count && self.recent(now)),
            None => self.recent(now),
        }
    }

    /// Whether the reach vouches for how far the source goes where
    /// nobody may ask it (the answer a card's check is told its verdict
    /// in, the cached batch, a site closed to requests): it covers the count, or a walk ended
    /// within the hour. An older "not there" says nothing of now.
    #[must_use]
    pub fn vouches(self, count: Option<u32>, now: u64) -> bool {
        count.is_some_and(|count| self.covers(count)) || self.recent(now)
    }

    /// The reach after a walk that saw a player as far as `seen`, and
    /// ran to its end at `(asked_to, now)` when `settled`.
    #[must_use]
    pub fn widened(self, seen: u32, settled: Option<(u32, u64)>) -> Self {
        let (asked_to, asked_at) = settled.unwrap_or((self.asked_to, self.asked_at));
        Self {
            through: self.through.max(seen),
            asked_to,
            asked_at,
        }
    }
}

/// The count a walk under `ceiling` is asked up to: `None` for none.
#[must_use]
pub const fn asked_up_to(ceiling: Ceiling) -> Option<u32> {
    match ceiling {
        Ceiling::Count(count) | Ceiling::Hint(count) => Some(count),
        Ceiling::Unknown => None,
    }
}

#[cfg(test)]
#[path = "reach_test.rs"]
mod tests;

#[cfg(test)]
#[path = "reach_prop_test.rs"]
mod prop_tests;
