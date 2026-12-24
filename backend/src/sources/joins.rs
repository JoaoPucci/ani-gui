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

use crate::cache::as_of::Reading;
use crate::cache::{meta_cache_delete, meta_cache_get, meta_cache_put, SqlitePool};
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
    kept_in(&Reading::now(pool), scope)
}

/// [`kept`], the row read as `reading` reads it, its end noted in
/// `reading` ([`crate::cache::as_of`]).
#[must_use]
pub fn kept_in(reading: &Reading<'_>, scope: &ShowScope<'_>) -> Vec<Join> {
    reading
        .get(&key(scope))
        .and_then(|body| serde_json::from_str(&body).ok())
        .unwrap_or_default()
}

/// The last episode `scope`'s source's file for `first` holds, when it
/// holds more than `first`.
#[must_use]
pub fn covers(pool: &SqlitePool, scope: &ShowScope<'_>, first: u32) -> Option<u32> {
    kept(pool, scope)
        .into_iter()
        .find(|join| join.first == first)
        .map(|join| join.last)
}

/// One read and write of a joins row at a time in this process.
static WRITING: std::sync::Mutex<()> = std::sync::Mutex::new(());

fn change(pool: &SqlitePool, scope: &ShowScope<'_>, edit: impl FnOnce(&mut Vec<Join>)) {
    let _turn = WRITING
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    let was = kept(pool, scope);
    let mut joins = was.clone();
    edit(&mut joins);
    if joins == was {
        return;
    }
    let key = key(scope);
    if joins.is_empty() {
        if meta_cache_delete(pool, &key).is_err() {
            tracing::debug!(source = scope.source.label(), "sources: a join not dropped");
        }
        // Counted once written, so no response says the new count
        // while the old row is still read.
        crate::sources::kept_revision::moved();
        return;
    }
    let written = serde_json::to_string(&joins)
        .ok()
        .is_some_and(|body| meta_cache_put(pool, &key, &body, KEPT_SECS).is_ok());
    if !written {
        tracing::debug!(source = scope.source.label(), "sources: a join not kept");
    }
    crate::sources::kept_revision::moved();
}

/// Keep `join` as `scope`'s source's, in place of any other join of a
/// file that holds one of its episodes.
pub fn record(pool: &SqlitePool, scope: &ShowScope<'_>, join: Join) {
    change_alone(pool, scope, |firsts| {
        firsts.retain(|first| *first != join.first)
    });
    change(pool, scope, |joins| {
        joins.retain(|kept| kept.last < join.first || join.last < kept.first);
        joins.push(join);
        joins.sort_by_key(|kept| kept.first);
    });
}

/// Forget that `scope`'s source's file for `first` holds more than
/// `first`.
pub fn forget(pool: &SqlitePool, scope: &ShowScope<'_>, first: u32) {
    change(pool, scope, |joins| {
        joins.retain(|kept| kept.first != first)
    });
}

#[path = "joins_alone.rs"]
mod alone;
use alone::change_alone;
pub use alone::{held_alone, held_alone_in, note_alone, reaches};

#[cfg(test)]
#[path = "joins_test.rs"]
mod tests;
