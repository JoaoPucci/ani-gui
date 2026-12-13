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

mod copies {
    //! What the sources keep of a file is kept of the numbered copy
    //! alone, so a file another copy served says nothing by it.

    use super::super::{moved_to, served};
    use crate::offer::plan::Which;
    use crate::offer::play::Resolved;
    use crate::offer::run::Played;
    use crate::sources::facts::ShowScope;
    use crate::sources::joins::{self, Join};
    use crate::sources::registry::ORDER;
    use crate::sources::{Audio, EpisodeAsk, Served};

    const JOIN: Join = Join {
        first: 1,
        last: 2,
        secs: 2_868,
        split: 1_440,
    };

    fn ask() -> EpisodeAsk {
        crate::offer::run::fake::ask("1")
    }

    /// The file of episode 1 the listing source served, in the copy
    /// labelled `copy`, or the one of a show listed once.
    fn resolved(copy: Option<&str>) -> Resolved {
        let served = Served::stood_in("https://cdn.invalid/1.m3u8".into(), None, Vec::new());
        Resolved {
            show: crate::offer::run::fake::show(),
            played: Played {
                source: ORDER[2],
                which: Which::AsAsked,
                served: match copy {
                    Some(label) => served.in_copy(label),
                    None => served,
                },
                alone: false,
            },
        }
    }

    #[test]
    fn a_file_another_copy_served_holds_nothing_the_numbered_copy_keeps() {
        let pool = crate::cache::open_in_memory().expect("in-memory cache");
        let scope = ShowScope::new(ORDER[2], "7", Audio::Sub);
        joins::record(&pool, &scope, JOIN);
        for numbered in [None, Some("standard")] {
            assert_eq!(
                served(&pool, "7", &ask(), &resolved(numbered)),
                (Some(2), Some(1_440)),
                "{numbered:?}"
            );
        }
        assert_eq!(
            served(&pool, "7", &ask(), &resolved(Some("uncensored"))),
            (None, None)
        );
    }

    #[test]
    fn a_file_another_copy_served_plays_the_place_in_its_own_episode() {
        // Continue's place in 2 came from the numbered copy's file of 1
        // and 2. A file another copy served at 1 holds what that copy
        // lists, which nothing kept says reaches 2, so 2 plays as its
        // own episode, whatever the numbered copy keeps.
        let pool = crate::cache::open_in_memory().expect("in-memory cache");
        let scope = ShowScope::new(ORDER[2], "7", Audio::Sub);
        let uncensored = || resolved(Some("uncensored"));
        assert_eq!(
            moved_to(&pool, "7", &ask(), &uncensored(), Some(2)),
            Some(2)
        );
        joins::record(&pool, &scope, JOIN);
        assert_eq!(
            moved_to(&pool, "7", &ask(), &uncensored(), Some(2)),
            Some(2)
        );
        // The numbered copy's own file of 1 and 2 holds the place.
        assert_eq!(moved_to(&pool, "7", &ask(), &resolved(None), Some(2)), None);
        joins::forget(&pool, &scope, 1);
        joins::note_alone(&pool, &scope, 1);
        assert_eq!(
            moved_to(&pool, "7", &ask(), &uncensored(), Some(2)),
            Some(2)
        );
        assert_eq!(
            moved_to(&pool, "7", &ask(), &resolved(None), Some(2)),
            Some(2)
        );
        // No place, or one not after the episode, moves nothing.
        assert_eq!(moved_to(&pool, "7", &ask(), &uncensored(), None), None);
        assert_eq!(moved_to(&pool, "7", &ask(), &uncensored(), Some(1)), None);
    }
}
