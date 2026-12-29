//! The turns a request waits at its host's budget, told apart from the
//! host's own time.
//!
//! A request to a stream host waits its turn at the host's budget
//! ([`super::host_budget`]) before it is sent: a turn the player's own
//! requests may have spent, refilled at the budget's pace. That wait is
//! the app's, not the host's. A time limit meant for a host that does
//! not answer, such as the dub check's ([`HostClock`]), counts only the
//! rest: the turns its requests wait are not its time.
//!
//! The time counted is the time no request of the work was waiting a
//! turn. A request the host is answering while another of the same
//! work waits its turn beside it gains no time on the clock meanwhile,
//! so a host that hangs beside such turns is cut later by the turns'
//! length: a refill or two at the player's turn, and as long as a
//! player holds the host's turns at the background's.

use std::future::Future;
use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;

use tokio::time::Instant;

tokio::task_local! {
    /// The turns of the work a [`HostClock`] runs, for the requests it
    /// sends to note theirs in.
    static TURNS: Arc<Turns>;
}

/// How long, in all, the requests of one piece of work were waiting
/// for a turn: the time at least one of them was, so turns waited side
/// by side count once.
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
pub(crate) struct Waiting {
    /// The requests waiting now.
    waiting: u32,
    /// When the requests waiting now began to, the first of them.
    since: Option<Instant>,
    /// The turns waited before `since`.
    waited: Duration,
}

impl Waiting {
    /// A request begins waiting at `at`.
    pub(crate) fn entered(self, at: Instant) -> Self {
        Self {
            waiting: self.waiting + 1,
            since: self.since.or(Some(at)),
            waited: self.waited,
        }
    }

    /// A request stops waiting at `at`: served its turn, or dropped.
    pub(crate) fn left(self, at: Instant) -> Self {
        match (self.waiting, self.since) {
            (1, Some(since)) => Self {
                waiting: 0,
                since: None,
                waited: self.waited + at.saturating_duration_since(since),
            },
            (0, _) => self,
            _ => Self {
                waiting: self.waiting - 1,
                ..self
            },
        }
    }

    /// The turns waited by `at`, those still being waited included.
    pub(crate) fn waited_by(self, at: Instant) -> Duration {
        self.waited
            + self
                .since
                .map_or(Duration::ZERO, |since| at.saturating_duration_since(since))
    }
}

/// The [`Waiting`] of one piece of work, shared by its requests.
#[derive(Debug, Default)]
struct Turns(Mutex<Waiting>);

impl Turns {
    fn update(&self, change: impl FnOnce(Waiting) -> Waiting) {
        let mut waiting = self.0.lock().unwrap_or_else(PoisonError::into_inner);
        *waiting = change(*waiting);
    }

    fn waiting(&self) -> bool {
        self.0
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .waiting
            > 0
    }

    fn waited_by(&self, at: Instant) -> Duration {
        self.0
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .waited_by(at)
    }
}

/// A turn being waited, left when it is dropped: served, or the
/// request given up.
struct Turn(Arc<Turns>);

impl Drop for Turn {
    fn drop(&mut self) {
        self.0.update(|waiting| waiting.left(Instant::now()));
    }
}

/// `admit`, a request's wait for its turn at a host's budget, noted as
/// a turn of the work a [`HostClock`] runs it within, if any.
pub(crate) async fn waited<F: Future>(admit: F) -> F::Output {
    let Ok(turns) = TURNS.try_with(Arc::clone) else {
        return admit.await;
    };
    turns.update(|waiting| waiting.entered(Instant::now()));
    let _turn = Turn(turns);
    admit.await
}

/// How soon a clock looks again while a turn is waited, at the least:
/// the host's time is not spent while one is, so the work is cut at
/// most this late, when a request the host is answering beside it runs
/// out of time.
const REARM: Duration = Duration::from_millis(100);

/// A time limit on the host's own time: what is left of it, across the
/// pieces of work run within it.
#[derive(Debug, Clone, Copy)]
pub(crate) struct HostClock {
    left: Duration,
}

impl HostClock {
    /// A clock with `limit` of the host's time.
    pub(crate) const fn new(limit: Duration) -> Self {
        Self { left: limit }
    }

    /// `work`, run while the host's time it takes, all but the turns its
    /// requests wait ([`waited`]), is within what is left: `None` once
    /// it is not, the work dropped. What it took is gone from what is
    /// left.
    pub(crate) async fn within<F: Future>(&mut self, work: F) -> Option<F::Output> {
        let turns = Arc::new(Turns::default());
        let started = Instant::now();
        let work = TURNS.scope(Arc::clone(&turns), work);
        tokio::pin!(work);
        let mut deadline = started + self.left;
        let out = loop {
            tokio::select! {
                biased;
                out = &mut work => break Some(out),
                () = tokio::time::sleep_until(deadline) => {
                    let now = Instant::now();
                    deadline = started + self.left + turns.waited_by(now);
                    if deadline <= now {
                        break None;
                    }
                    // While a turn is waited the host's time is not
                    // spent: look again no sooner than `REARM`.
                    if turns.waiting() {
                        deadline = deadline.max(now + REARM);
                    }
                }
            }
        };
        let now = Instant::now();
        let took = now
            .saturating_duration_since(started)
            .saturating_sub(turns.waited_by(now));
        self.left = self.left.saturating_sub(took);
        out
    }
}

#[cfg(test)]
#[path = "turn_wait_test.rs"]
mod tests;
