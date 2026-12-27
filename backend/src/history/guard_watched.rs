//! Whether a row was watched after a moment on the file: what a watch
//! tried again asks of the history before it writes over the row.

use super::{Held, HistoryEntry, Result};

/// Whether the row of the show `id` among `entries` carries a watch
/// moment later than `at_ms`, in the history's milliseconds since the
/// epoch. A watch tried again asks it of the moment its first try was
/// asked: the guard's own moments are this process's, so they neither
/// reach back past the try that is asking nor survive a restart, while
/// the row's moment is on the file. A row with no moment, or one
/// watched at `at_ms` or before, was not watched after it.
#[must_use]
pub fn watched_after(entries: &[HistoryEntry], id: &str, at_ms: i64) -> bool {
    entries
        .iter()
        .any(|e| e.id == id && e.watched_at.is_some_and(|at| at > at_ms))
}

impl Held<'_> {
    /// Whether the show `id`'s row was given a watch moment after
    /// `at_ms` ([`watched_after`]), read from the file.
    ///
    /// # Errors
    /// The file exists but cannot be read.
    pub fn watched_after(&self, id: &str, at_ms: i64) -> Result<bool> {
        Ok(watched_after(&self.rows()?, id, at_ms))
    }
}
