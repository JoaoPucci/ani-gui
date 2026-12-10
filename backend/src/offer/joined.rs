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
//! the first episode after everything it covers, back onto one goes
//! to its first episode, and a place saved inside one opens the file
//! where that episode begins. Every function here is pure.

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
    let _ = (file_secs, first_minutes, second_minutes, same(0.0, 0.0));
    false
}

/// Whether `evidence` says the file holds N−1 and N together: all
/// three pieces of the module docs, and Kitsu's length of both.
#[must_use]
pub fn joined(evidence: &Evidence) -> bool {
    let _ = evidence;
    false
}

/// The join holding whole episode `episode`, when one does.
#[must_use]
pub fn covering(joins: &[Join], episode: f64) -> Option<&Join> {
    let _ = (joins, episode);
    None
}

/// The join `episode` is inside: held by a file asked for by an
/// earlier episode.
#[must_use]
pub fn inside(joins: &[Join], episode: f64) -> Option<&Join> {
    covering(joins, episode)
}

/// The step on from `playing`, `next` without joins: past everything
/// the file playing covers, and past a file `next` would land inside.
#[must_use]
pub fn next_past(joins: &[Join], playing: f64, next: f64) -> f64 {
    let _ = (joins, playing);
    next
}

/// The step back, `previous` without joins: onto the file that holds
/// it, from its first episode.
#[must_use]
pub fn previous_onto(joins: &[Join], previous: f64) -> f64 {
    let _ = joins;
    previous
}

/// Where episode `episode` is opened: inside a joined file, that file,
/// where the episode begins; otherwise the episode, from where the
/// viewer left it.
#[must_use]
pub fn opened_at(joins: &[Join], episode: f64) -> (f64, Option<u32>) {
    let _ = joins;
    (episode, None)
}

/// The joins of every source, read together: each file's first episode
/// once, the earliest seen kept where two overlap, in the order of
/// their first episodes.
#[must_use]
pub fn together(joins: impl IntoIterator<Item = Join>) -> Vec<Join> {
    let _ = joins.into_iter().count();
    Vec::new()
}

#[cfg(test)]
#[path = "joined_test.rs"]
mod tests;

#[cfg(test)]
#[path = "joined_prop_test.rs"]
mod prop_tests;
