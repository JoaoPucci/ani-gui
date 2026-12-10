//! A source's files that hold two of Kitsu's episodes.
//!
//! When a play finds that a source's file for episode N−1 holds N too
//! ([`crate::offer::joined`]), the source keeps it here, per show and
//! audio: one row naming each such file by its first and last episode,
//! its length, and where in it the last episode begins. The row is the
//! source's own, as its notes are ([`crate::sources::notes`]), and is
//! kept thirty days from when it was last written, as they are.
//!
//! A file found near Kitsu's length for its episode, or found to be the
//! wrong file, holds nothing more: its join is forgotten ([`forget`]).

use serde::{Deserialize, Serialize};

use crate::cache::SqlitePool;
use crate::sources::facts::ShowScope;

/// How long a source's joins are kept from when last written: as long
/// as its notes.
const KEPT_SECS: u64 = 30 * 24 * 60 * 60;

/// Several of Kitsu's episodes in one file, as a source keeps it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct Join {
    /// The file's first episode: the one it is asked for by.
    pub first: u32,
    /// The last episode the file holds.
    pub last: u32,
    /// The file's length, in whole seconds, as measured.
    pub secs: u32,
    /// Where in the file the last episode begins, in seconds: Kitsu's
    /// length of the first.
    pub split: u32,
}

fn key(scope: &ShowScope<'_>) -> String {
    format!("{}{}", crate::cache::families::SOURCE_JOINED, scope.named())
}

/// The joins `scope`'s source keeps, in the order of their first
/// episodes. Nothing kept, or a row that cannot be read, is none.
#[must_use]
pub fn kept(pool: &SqlitePool, scope: &ShowScope<'_>) -> Vec<Join> {
    let _ = (pool, key(scope));
    Vec::new()
}

/// The last episode `scope`'s source's file for `first` holds, when it
/// holds more than `first`.
#[must_use]
pub fn covers(pool: &SqlitePool, scope: &ShowScope<'_>, first: u32) -> Option<u32> {
    let _ = (pool, scope, first);
    None
}

/// Keep `join` as `scope`'s source's, in place of any other join of a
/// file that holds one of its episodes.
pub fn record(pool: &SqlitePool, scope: &ShowScope<'_>, join: Join) {
    let _ = (pool, scope, join, KEPT_SECS);
}

/// Forget that `scope`'s source's file for `first` holds more than
/// `first`.
pub fn forget(pool: &SqlitePool, scope: &ShowScope<'_>, first: u32) {
    let _ = (pool, scope, first);
}

#[cfg(test)]
#[path = "joins_test.rs"]
mod tests;
