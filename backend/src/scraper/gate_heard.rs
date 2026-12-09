//! Whether the provider has been heard from: any response at all, as
//! the transport sees it — a `#[path]` child module of `gate`, beside
//! the breaker's own bookkeeping, which counts only what an attempt
//! made of the responses.

use super::*;

impl ScraperGate {
    /// Note that the provider sent a response at `at`, whatever its
    /// status.
    pub fn note_heard(&self, at: Instant) {
        let mut s = self.inner.lock().expect("gate lock");
        s.heard_at = Some(s.heard_at.map_or(at, |was| was.max(at)));
    }

    /// Whether the provider has sent any response since the app
    /// started.
    #[must_use]
    pub fn has_heard(&self) -> bool {
        self.inner.lock().expect("gate lock").heard_at.is_some()
    }

    /// Whether the provider has sent any response at `since` or later.
    #[must_use]
    pub fn heard_since(&self, since: Instant) -> bool {
        self.inner
            .lock()
            .expect("gate lock")
            .heard_at
            .is_some_and(|at| at >= since)
    }
}
