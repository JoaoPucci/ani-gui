//! Whether a row was watched after a moment on the file: what a watch
//! tried again asks of the history before it writes over the row.

use std::path::Path;
use std::sync::atomic::{AtomicI64, Ordering};

use super::{Epoch, Held, HistoryEntry, Result};

/// When the viewer asked for a watch: the guard's moment, which a
/// removal of the show or a clear of the history since stands over,
/// and the wall clock's, in the history's milliseconds since the epoch.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct WatchAsked {
    /// The guard's moment the request began.
    pub begun: Epoch,
    /// The wall clock's moment the viewer asked for the watch.
    pub at_ms: i64,
}

/// The last moment [`WatchAsked::now`] gave.
static LAST_GIVEN: AtomicI64 = AtomicI64::new(0);

impl WatchAsked {
    /// A watch the backend is asked for now: the wall clock's moment,
    /// later than every one it gave before, so two watches asked one
    /// after the other in this process never share a moment.
    #[must_use]
    pub fn now(path: &Path) -> Self {
        Self::issued(super::epoch(path))
    }

    /// [`Self::now`] for a request whose guard moment, `begun`, was
    /// taken already.
    #[must_use]
    pub fn issued(begun: Epoch) -> Self {
        let wall = crate::history::now_ms();
        let given = LAST_GIVEN
            .fetch_update(Ordering::SeqCst, Ordering::SeqCst, |last| {
                Some(wall.max(last + 1))
            })
            .map_or(wall, |last| wall.max(last + 1));
        Self {
            begun,
            at_ms: given,
        }
    }

    /// A watch the renderer asked for at `at_ms`, a request on the
    /// history at `path` beginning now. A moment later than now is
    /// taken for now: no watch is asked for in the future.
    #[must_use]
    pub fn asked(path: &Path, at_ms: i64) -> Self {
        Self {
            begun: super::epoch(path),
            at_ms: at_ms.min(crate::history::now_ms()),
        }
    }
}

/// Whether the row of the show `id` among `entries` carries a watch
/// moment later than `at_ms`, in the history's milliseconds since the
/// epoch: a row's moment is when the viewer asked for the watch it
/// records, so a row watched after `at_ms` carries a watch asked for
/// later than one asked for at `at_ms`. The guard's own moments are
/// this process's, so they neither reach back past a request nor
/// survive a restart, while the row's moment is on the file. A row
/// with no moment, or one watched at `at_ms` or before, was not watched
/// after it.
#[must_use]
pub fn watched_after(entries: &[HistoryEntry], id: &str, at_ms: i64, now_ms: i64) -> bool {
    let _ = now_ms;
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
        Ok(watched_after(
            &self.rows()?,
            id,
            at_ms,
            crate::history::now_ms(),
        ))
    }

    /// Whether a watch of the show `id` asked for at `at_ms`, its
    /// request begun as `since` says, is stood over: by a removal of the
    /// show, or a clear of the history, since the request began
    /// ([`Held::removed_since`]), or by a row of the show watched after
    /// the moment it was asked for ([`watched_after`]). How the watches
    /// of a show reached the file plays no part: the one asked for last
    /// keeps the row.
    ///
    /// # Errors
    /// The file exists but cannot be read.
    pub fn stood_over(&self, since: super::Asked<'_>, at_ms: i64, id: &str) -> Result<bool> {
        Ok(self.removed_since(since, id) || self.watched_after(id, at_ms)?)
    }
}
