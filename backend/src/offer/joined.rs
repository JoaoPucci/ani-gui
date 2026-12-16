//! Several of the catalogue's episodes in one file: what says a file
//! is one, and where a viewer goes across one.
//!
//! Kitsu lists Gintama's episodes 1 and 2 at 24 minutes each, and the
//! sources hold one 48-minute file at 1 and nothing at 2. A file is
//! taken to hold episode N−1 and episode N together only on three
//! pieces of evidence, all of them required ([`joined`]):
//!
//! 1. the length check took the file at N−1 for a real long file: far
//!    from Kitsu's length of N−1, and the same length as another
//!    source's file ([`super::length_check`]);
//! 2. its length is the same as Kitsu's lengths of N−1 and N together
//!    ([`holds_both`]);
//! 3. the source that served it says it has nothing at N.
//!
//! Without Kitsu's length of either episode nothing is joined, and N
//! is a plain hole. Dragon Ball Daima's first episode (32.1 minutes
//! against 23 and 23) is a long premiere, not two episodes, and fails
//! the second.
//!
//! What is found is kept by the source that served the file
//! ([`crate::sources::joins`]), and read back as [`Join`]s, from which
//! the pages' steps are worked out here: on from a joined file goes to
//! the first episode after everything it covers, and so does a step
//! from an extra beside one that would land inside it; back onto one
//! goes to its first episode, and a place saved inside one opens the
//! file where that episode begins. A file holding a later episode a
//! switched-on source is known to hold on its own is not one a step
//! reads ([`standing`]), so a step into that episode lands on it. Every
//! function here is pure.

use serde::Serialize;

use super::length_check::same;
pub use crate::sources::joins::Join;

/// A joined file, as the pages are told of it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub struct Joined {
    /// The file's first episode.
    pub first: u32,
    /// The last episode it holds.
    pub last: u32,
    /// Its length, in whole seconds.
    pub secs: u32,
}

impl From<&Join> for Joined {
    fn from(join: &Join) -> Self {
        Self {
            first: join.first,
            last: join.last,
            secs: join.secs,
        }
    }
}

/// What is known of a file played at episode N−1 and of episode N.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Evidence {
    /// Whether the length check took the file for a real long file.
    pub confirmed_long: bool,
    /// The file's measured length, in seconds.
    pub file_secs: f64,
    /// Kitsu's length of N−1, in minutes, when it has one.
    pub first_minutes: Option<u32>,
    /// Kitsu's length of N, in minutes, when it has one.
    pub second_minutes: Option<u32>,
    /// Whether the source that served the file has nothing at N.
    pub second_absent: bool,
}

/// Whether a file of `file_secs` seconds is as long as two episodes
/// of `first_minutes` and `second_minutes` minutes together
/// ([`same`]).
#[must_use]
pub fn holds_both(file_secs: f64, first_minutes: u32, second_minutes: u32) -> bool {
    let together = (f64::from(first_minutes) + f64::from(second_minutes)) * 60.0;
    same(file_secs, together)
}

/// Whether `evidence` says the file holds N−1 and N together: all
/// three pieces of the module docs, and Kitsu's length of both.
#[must_use]
pub fn joined(evidence: &Evidence) -> bool {
    let (Some(first), Some(second)) = (evidence.first_minutes, evidence.second_minutes) else {
        return false;
    };
    evidence.confirmed_long
        && holds_both(evidence.file_secs, first, second)
        && evidence.second_absent
}

/// The join holding whole episode `episode`, when one does.
#[must_use]
pub fn covering(joins: &[Join], episode: f64) -> Option<&Join> {
    if episode.fract() != 0.0 {
        return None;
    }
    joins
        .iter()
        .find(|join| f64::from(join.first) <= episode && episode <= f64::from(join.last))
}

/// The join `episode` is inside: held by a file asked for by an
/// earlier episode.
#[must_use]
pub fn inside(joins: &[Join], episode: f64) -> Option<&Join> {
    covering(joins, episode).filter(|join| f64::from(join.first) < episode)
}

/// The step on from `playing`, `next` without joins: past everything
/// the file playing covers, and past a file `next` would land inside.
#[must_use]
pub fn next_past(joins: &[Join], playing: f64, next: f64) -> f64 {
    covering(joins, playing)
        .or_else(|| inside(joins, next))
        .map_or(next, |join| f64::from(join.last) + 1.0)
}

/// The step on from `playing`, `next` without joins, across `on`, the
/// file playing as far as its play said, and `kept`, every file kept:
/// past everything the file playing covers ([`next_past`]). From an
/// episode no kept file holds, an extra listed beside them, a step
/// that would land inside a kept file goes past it, as a step back
/// goes onto its first episode ([`previous_onto`]), whatever another
/// source lists apart. From an episode a kept file holds, only the
/// file playing is stepped past, as it may hold its episode alone.
#[must_use]
pub fn next_across(on: &[Join], kept: &[Join], playing: f64, next: f64) -> f64 {
    let files = if covering(kept, playing).is_some() {
        on
    } else {
        kept
    };
    next_past(files, playing, next)
}

/// The step back, `previous` without joins: onto the file that holds
/// it, from its first episode.
#[must_use]
pub fn previous_onto(joins: &[Join], previous: f64) -> f64 {
    inside(joins, previous).map_or(previous, |join| f64::from(join.first))
}

/// Where episode `episode` is opened: inside a joined file, that file,
/// where the episode begins; otherwise the episode, from where the
/// viewer left it.
#[must_use]
pub fn opened_at(joins: &[Join], episode: f64) -> (f64, Option<u32>) {
    inside(joins, episode).map_or((episode, None), |join| {
        (f64::from(join.first), Some(join.split))
    })
}

/// The joins a step reads, of `joins`: every one but a file holding a
/// later episode `alone` names, one a switched-on source is known to
/// hold on its own (`crate::offer::steps_joined`'s reading of it).
/// Stepping into such an episode lands on it, on its own; a file
/// whose later episodes nobody is known to hold alone is stepped past
/// and back onto, as the steps here do.
#[must_use]
pub fn standing(joins: &[Join], alone: &[u32]) -> Vec<Join> {
    joins
        .iter()
        .filter(|join| !alone.iter().any(|n| join.first < *n && *n <= join.last))
        .copied()
        .collect()
}

/// The joins of every source, read together: each file's first episode
/// once, the earliest seen kept where two overlap, in the order of
/// their first episodes.
#[must_use]
pub fn together(joins: impl IntoIterator<Item = Join>) -> Vec<Join> {
    let mut all: Vec<Join> = joins
        .into_iter()
        .filter(|join| join.first >= 1 && join.last > join.first)
        .collect();
    all.sort_by_key(|join| join.first);
    let mut kept: Vec<Join> = Vec::with_capacity(all.len());
    for join in all {
        if kept.last().is_none_or(|before| before.last < join.first) {
            kept.push(join);
        }
    }
    kept
}

#[cfg(test)]
#[path = "joined_test.rs"]
mod tests;

#[cfg(test)]
#[path = "joined_prop_test.rs"]
mod prop_tests;
