//! Whether the provider has been heard from: any response at all, as
//! the transport sees it — a `#[path]` child module of `gate`, beside
//! the breaker's own bookkeeping, which counts only what an attempt
//! made of the responses.

use super::*;

impl ScraperGate {
    /// Note that the provider sent a response at `at`, whatever its
    /// status.
    pub fn note_heard(&self, at: Instant) {
        let _ = at;
    }

    /// Whether the provider has sent any response since the app
    /// started.
    #[must_use]
    pub fn has_heard(&self) -> bool {
        false
    }

    /// Whether the provider has sent any response at `since` or later.
    #[must_use]
    pub fn heard_since(&self, since: Instant) -> bool {
        let _ = since;
        false
    }
}
