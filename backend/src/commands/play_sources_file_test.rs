//! Which failures of the later episode's play leave the file served to
//! be played as asked.

use super::nothing_has;
use crate::error::AniError;

#[test]
fn a_later_episode_nothing_has_leaves_the_file_served() {
    // No dub of it is as final as no stream of it: every source that
    // could have been asked was, and none served a dub.
    for error in [
        AniError::EpisodeUnavailable,
        AniError::NoDub { sub_served: true },
        AniError::NoDub { sub_served: false },
    ] {
        assert!(nothing_has(&error), "{error:?}");
    }
}

#[test]
fn a_later_episode_that_may_pass_fails_the_play() {
    for error in [
        AniError::NotPlayableNow,
        AniError::Network,
        AniError::Upstream { status: 503 },
    ] {
        assert!(!nothing_has(&error), "{error:?}");
    }
}
