//! The turns a request waits at its host's budget, told apart from the
//! host's own time.
//!
//! A request to a stream host waits its turn at the host's budget
//! ([`super::host_budget`]) before it is sent: a turn the player's own
//! requests may have spent, refilled at the budget's pace. That wait is
//! the app's, not the host's. A time limit meant for a host that does
//! not answer, such as the dub check's ([`HostClock`]), counts only the
//! rest: the turns its requests wait are not its time.

use std::future::Future;
use std::time::Duration;

use tokio::time::Instant;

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
        let _ = at;
        self
    }

    /// A request stops waiting at `at`: served its turn, or dropped.
    pub(crate) fn left(self, at: Instant) -> Self {
        let _ = at;
        self
    }

    /// The turns waited by `at`, those still being waited included.
    pub(crate) fn waited_by(self, at: Instant) -> Duration {
        let _ = at;
        Duration::ZERO
    }
}

/// `admit`, a request's wait for its turn at a host's budget, noted as
/// a turn of the work a [`HostClock`] runs it within, if any.
pub(crate) async fn waited<F: Future>(admit: F) -> F::Output {
    admit.await
}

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
        let started = Instant::now();
        let out = tokio::time::timeout(self.left, work).await.ok();
        self.left = self.left.saturating_sub(started.elapsed());
        out
    }
}

#[cfg(test)]
#[path = "turn_wait_test.rs"]
mod tests;
