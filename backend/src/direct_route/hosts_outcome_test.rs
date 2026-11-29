//! The gate hears a placement's host reads as their ending says.

use super::heard;
use crate::error::AniError;
use crate::scraper::gate::ScrapeOutcome;
use proptest::prelude::*;

#[test]
fn an_answer_is_health() {
    assert_eq!(
        heard(&Ok::<_, AniError>(vec![true])),
        Some(ScrapeOutcome::Success)
    );
}

#[test]
fn the_gates_own_refusal_is_heard_as_nothing() {
    assert_eq!(heard::<()>(&Err(AniError::GateRefused)), None);
}

#[test]
fn any_other_failure_is_distress() {
    for error in [
        AniError::Network,
        AniError::Timeout,
        AniError::Upstream { status: 503 },
    ] {
        assert_eq!(heard::<()>(&Err(error)), Some(ScrapeOutcome::Failure));
    }
}

proptest! {
    /// A rate limit pauses the gate for as long as the hosts asked.
    #[test]
    fn a_rate_limit_pauses_for_what_was_asked(secs in proptest::option::of(0u64..100_000)) {
        let got = heard::<()>(&Err(AniError::RateLimited { retry_after_secs: secs, refused_by: None }));
        prop_assert_eq!(
            got,
            Some(ScrapeOutcome::RateLimited { retry_after: secs.map(std::time::Duration::from_secs) })
        );
    }
}
