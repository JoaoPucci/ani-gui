//! What the direct route's gate hears of a placement's own host reads
//! — split from `shared_read.rs` so each file stays inside the
//! complexity ratchet's per-file bar.

use crate::error::AniError;
use crate::scraper::gate::ScrapeOutcome;

/// The outcome the gate records for host reads that ended in
/// `answered`: an answer is health, a rate limit its pause, the gate's
/// own refusal nothing at all — it sent no request — and any other
/// failure distress.
#[must_use]
pub(super) fn heard<T>(answered: &Result<T, AniError>) -> Option<ScrapeOutcome> {
    match answered {
        Ok(_) => Some(ScrapeOutcome::Success),
        Err(AniError::GateRefused) => None,
        Err(AniError::RateLimited {
            retry_after_secs, ..
        }) => Some(ScrapeOutcome::RateLimited {
            retry_after: retry_after_secs.map(std::time::Duration::from_secs),
        }),
        Err(_) => Some(ScrapeOutcome::Failure),
    }
}

#[cfg(test)]
#[path = "hosts_outcome_test.rs"]
mod tests;
