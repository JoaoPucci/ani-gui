//! Which failures of the later episode's play leave the file served to
//! be played as asked.

use super::nothing_has;
use crate::error::AniError;

#[test]
fn a_later_episode_nothing_has_leaves_the_file_served() {
    assert!(nothing_has(&AniError::EpisodeUnavailable));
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
