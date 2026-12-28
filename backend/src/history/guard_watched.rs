//! When a watch was asked for, and whether the history holds a watch
//! of the show asked for later: what every watch asks of the history
//! before it writes over the row.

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

/// How far behind the last moment given the clock may be and still be
/// waited for: further, it was stepped back.
const STEPPED_BACK_MS: i64 = 50;

/// Whether the moment `wall` may be given, the last given being `last`,
/// after waiting `waited` for the clock to pass it: later than it,
/// behind it by more than [`STEPPED_BACK_MS`], a clock stepped back, or
/// once the wait has lasted longer than that, a clock that does not
/// move. Given then, it may equal the last, a tie the later write wins.
#[must_use]
pub fn gives(last: i64, wall: i64, waited: std::time::Duration) -> bool {
    let bound = std::time::Duration::from_millis(STEPPED_BACK_MS.unsigned_abs());
    wall > last || last - wall > STEPPED_BACK_MS || waited > bound
}

impl WatchAsked {
    /// A watch the backend is asked for now: the wall clock's moment,
    /// later than every one it gave before, so two watches asked one
    /// after the other in this process never share a moment, and never
    /// ahead of the clock, which a row dated after now would be
    /// ([`watched_after`]). A second watch in the same millisecond
    /// waits for the next ([`gives`]). A clock stepped back further
    /// than [`STEPPED_BACK_MS`] is taken as it is, and so, after waiting
    /// that long, is one that does not move: the moments then may
    /// repeat, or come before ones given earlier.
    #[must_use]
    pub fn now(path: &Path) -> Self {
        Self::issued(super::epoch(path))
    }

    /// [`Self::now`] for a request whose guard moment, `begun`, was
    /// taken already.
    #[must_use]
    pub fn issued(begun: Epoch) -> Self {
        let started = std::time::Instant::now();
        loop {
            let wall = crate::history::now_ms();
            let last = LAST_GIVEN.load(Ordering::SeqCst);
            if !gives(last, wall, started.elapsed()) {
                std::thread::yield_now();
                continue;
            }
            if LAST_GIVEN
                .compare_exchange(last, wall, Ordering::SeqCst, Ordering::SeqCst)
                .is_ok()
            {
                return Self { begun, at_ms: wall };
            }
        }
    }

    /// A watch the renderer asked for at `at_ms`, a request on the
    /// history at `path` beginning now. A moment later than now is
    /// taken for now: no watch is asked for in the future. So is one
    /// before the moments the history reads
    /// (from 2020, `WATCHED_AT_FLOOR_MS` in the history module), which
    /// a row could not hold.
    #[must_use]
    pub fn asked(path: &Path, at_ms: i64) -> Self {
        let now = crate::history::now_ms();
        Self {
            begun: super::epoch(path),
            at_ms: if (crate::history::WATCHED_AT_FLOOR_MS..=now).contains(&at_ms) {
                at_ms
            } else {
                now
            },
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
    entries
        .iter()
        .any(|e| e.id == id && e.watched_at.is_some_and(|at| at > at_ms && at <= now_ms))
}

/// Whether a link the user saved at `saved_ms` on the wall clock was
/// saved after a watch asked for at `asked_ms`, read at `now_ms`. A
/// link moment later than now proves nothing, as a row's does
/// ([`watched_after`]): a clock that ran ahead dated it, and put right
/// since, it would read as later than every watch asked for from then
/// on. Such a link is still newer than a watch whose request began
/// before it, which the guard's own moments tell
/// ([`Held::linked_since`]). Not a try of such a watch sent again once
/// the clock was put right: its request begins after the link, and the
/// moment it names, from its first try, is later than now and taken for
/// now. It records over the link, as a row dated ahead stands over no
/// watch: a link saved ahead of the clock proves nothing either way.
#[must_use]
pub fn linked_after(saved_ms: i64, asked_ms: i64, now_ms: i64) -> bool {
    saved_ms > asked_ms && saved_ms <= now_ms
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
