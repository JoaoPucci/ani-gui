//! What "Check now" records of an answer.

use super::*;
use crate::sources::health::{failure_of, Failure};
use proptest::prelude::*;

#[test]
fn an_answer_is_the_site_answering() {
    assert_eq!(outcome_of(&Ok(())), Some(Outcome::Answered));
}

#[test]
fn a_site_unreachable_or_refusing_the_client_is_down_at_once() {
    for error in [
        AniError::Network,
        AniError::DnsFailed {
            host: "site.invalid".into(),
        },
        AniError::Upstream { status: 403 },
        AniError::Upstream { status: 429 },
    ] {
        assert_eq!(
            outcome_of(&Err(error.clone())),
            Some(Outcome::Failed(Failure::AtOnce)),
            "{error:?}"
        );
    }
}

#[test]
fn a_site_out_of_time_on_the_check_is_down_at_once() {
    // A check is a trial the viewer asked for: a site that did not
    // answer it in time is down, as the page then says.
    assert_eq!(
        outcome_of(&Err(AniError::Timeout)),
        Some(Outcome::Failed(Failure::AtOnce))
    );
}

#[test]
fn a_server_error_counts_as_one_that_may_pass() {
    assert_eq!(
        outcome_of(&Err(AniError::Upstream { status: 503 })),
        Some(Outcome::Failed(Failure::InARow))
    );
}

#[test]
fn a_site_that_answers_about_the_thing_asked_answered() {
    for status in [400, 404, 410] {
        assert_eq!(
            outcome_of(&Err(AniError::Upstream { status })),
            Some(Outcome::Answered),
            "{status}"
        );
    }
}

#[test]
fn the_apps_own_failures_say_nothing_of_the_site() {
    for error in [AniError::GateRefused, AniError::Cache, AniError::Io] {
        assert_eq!(outcome_of(&Err(error.clone())), None, "{error:?}");
    }
}

proptest! {
    /// Any status the site answers with says something of it: a
    /// failure exactly where health counts one, and otherwise that it
    /// answered.
    #[test]
    fn every_status_says_something(status in 100u16..600) {
        let error = AniError::Upstream { status };
        let want = failure_of(&error).map_or(Outcome::Answered, Outcome::Failed);
        prop_assert_eq!(outcome_of(&Err(error)), Some(want));
    }
}
