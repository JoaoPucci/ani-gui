//! The health machine over every record, outcome and moment.

use super::*;
use proptest::prelude::*;

fn failure() -> impl Strategy<Value = Failure> {
    prop_oneof![
        Just(Failure::AtOnce),
        Just(Failure::InARow),
        Just(Failure::Slow)
    ]
}

fn outcome() -> impl Strategy<Value = Outcome> {
    prop_oneof![Just(Outcome::Answered), failure().prop_map(Outcome::Failed)]
}

fn health() -> impl Strategy<Value = Health> {
    prop_oneof![
        (0u64..1_000_000, 0u32..5, 0u32..3).prop_map(|(since, misses, slow)| Health::Up {
            since,
            misses,
            slow
        }),
        (0u64..1_000_000, 1u32..40, 0u64..1_000_000).prop_map(|(since, strikes, next_trial_at)| {
            Health::Down {
                since,
                strikes,
                next_trial_at,
            }
        }),
    ]
}

fn class() -> impl Strategy<Value = crate::sources::RequestClass> {
    use crate::sources::RequestClass::{CardCheck, Preparing, Recheck, ShowPage, ViewerPlay};
    prop_oneof![
        Just(ViewerPlay),
        Just(Preparing),
        Just(ShowPage),
        Just(CardCheck),
        Just(Recheck)
    ]
}

fn site() -> impl Strategy<Value = crate::sources::SiteAccess> {
    prop_oneof![
        Just(crate::sources::SiteAccess::Open),
        Just(crate::sources::SiteAccess::Closed)
    ]
}

proptest! {
    /// A cut says the site failed only for a request sent to the site
    /// and not paced behind what a viewer waits on: a closed request
    /// asked no site, and a paced one may have waited on the app.
    #[test]
    fn a_cut_fails_only_an_unpaced_request_to_the_site(class in class(), site in site()) {
        let cx = crate::sources::Cx { class, site };
        if site == crate::sources::SiteAccess::Closed || class.paced() {
            prop_assert!(!cut_is_failure(cx));
        } else {
            prop_assert!(cut_is_failure(cx));
        }
    }

    /// Switched off, a source is never asked, whatever it was.
    #[test]
    fn off_is_unusable(health in health(), now in any::<u64>()) {
        prop_assert_eq!(standing(true, health, now), Standing::Unusable);
    }

    /// A source that is up can be asked; only a down one waits.
    #[test]
    fn only_a_down_source_waits(health in health(), now in any::<u64>()) {
        let standing = standing(false, health, now);
        match health {
            Health::Up { .. } => prop_assert_eq!(standing, Standing::Usable),
            Health::Down { .. } => prop_assert_ne!(standing, Standing::Usable),
        }
    }

    /// A down source's trial is due from its moment on, and before it
    /// only while the wait left is one the machine could have set.
    #[test]
    fn a_trial_is_due_at_its_moment(
        since in any::<u64>(),
        strikes in 1u32..40,
        next_trial_at in any::<u64>(),
        now in any::<u64>(),
    ) {
        let health = Health::Down { since, strikes, next_trial_at };
        let due = now >= next_trial_at || next_trial_at - now > backoff(u32::MAX);
        prop_assert_eq!(standing(false, health, now) == Standing::TrialDue, due);
    }

    /// An answer always leaves the source up with no miss counted.
    #[test]
    fn an_answer_brings_it_up(health in health(), now in any::<u64>()) {
        let after_it = after(health, Outcome::Answered, now);
        let since = match health {
            Health::Up { since, .. } => since,
            Health::Down { .. } => now,
        };
        prop_assert_eq!(after_it, Health::Up { since, misses: 0, slow: 0 });
    }

    /// A failure on a down source is one more strike, and the next
    /// trial is the strike's wait from now. The moment it went down
    /// stays.
    #[test]
    fn a_failed_trial_is_one_more_strike(
        since in any::<u64>(),
        strikes in 1u32..40,
        next_trial_at in any::<u64>(),
        failure in failure(),
        now in 0u64..u64::MAX / 2,
    ) {
        let after_it = after(Health::Down { since, strikes, next_trial_at }, Outcome::Failed(failure), now);
        prop_assert_eq!(after_it, Health::Down {
            since,
            strikes: strikes + 1,
            next_trial_at: now + backoff(strikes + 1),
        });
    }

    /// The wait grows with the strikes, from a minute to half an hour.
    #[test]
    fn the_wait_is_bounded_and_grows(strikes in any::<u32>()) {
        let wait = backoff(strikes);
        prop_assert!((60..=1_800).contains(&wait));
        prop_assert!(backoff(strikes.saturating_add(1)) >= wait);
    }

    /// Whatever happens, in any order, a source goes down only on a
    /// failure, and comes up only on an answer.
    #[test]
    fn up_and_down_move_only_on_their_outcomes(
        outcomes in proptest::collection::vec(outcome(), 0..30),
    ) {
        let mut health = Health::default();
        for (now, outcome) in (0u64..).zip(outcomes) {
            let next = after(health, outcome, now);
            let (was_up, is_up) = (matches!(health, Health::Up { .. }), matches!(next, Health::Up { .. }));
            if was_up && !is_up {
                prop_assert!(matches!(outcome, Outcome::Failed(_)));
            }
            if !was_up && is_up {
                prop_assert_eq!(outcome, Outcome::Answered);
            }
            if let Outcome::Failed(Failure::AtOnce) = outcome {
                prop_assert!(!is_up);
            }
            health = next;
        }
    }

    /// Over any run of outcomes, a source is down exactly when the
    /// model says: down at once on a failure that takes it down at
    /// once, on the second slow answer in a row or the third other
    /// failure that may pass in a row, a run broken only by an answer;
    /// up again only on an answer.
    #[test]
    fn a_source_goes_down_as_its_runs_of_failures_say(
        outcomes in proptest::collection::vec(outcome(), 0..40),
    ) {
        let mut health = Health::default();
        let (mut down, mut since, mut misses, mut slow) = (false, 0u64, 0u32, 0u32);
        for (now, outcome) in (0u64..).zip(outcomes) {
            health = after(health, outcome, now);
            match outcome {
                Outcome::Answered => {
                    if down {
                        since = now;
                    }
                    (down, misses, slow) = (false, 0, 0);
                }
                Outcome::Failed(_) if down => {}
                Outcome::Failed(Failure::AtOnce) => down = true,
                Outcome::Failed(Failure::InARow) => {
                    misses += 1;
                    down = misses >= MISSES_TO_DOWN;
                }
                Outcome::Failed(Failure::Slow) => {
                    slow += 1;
                    down = slow >= SLOW_TO_DOWN;
                }
            }
            if down {
                prop_assert!(matches!(health, Health::Down { .. }), "{:?}", health);
            } else {
                prop_assert_eq!(health, Health::Up { since, misses, slow });
            }
        }
    }

    /// One slow answer never takes a source that is up down, whatever
    /// it had before, unless the answer before it since the last
    /// answer was slow too.
    #[test]
    fn one_slow_answer_alone_leaves_a_source_up(
        since in any::<u64>(),
        misses in 0u32..MISSES_TO_DOWN,
        now in any::<u64>(),
    ) {
        let health = Health::Up { since, misses, slow: 0 };
        let after_it = after(health, Outcome::Failed(Failure::Slow), now);
        prop_assert_eq!(after_it, Health::Up { since, misses, slow: 1 });
        prop_assert_eq!(standing(false, after_it, now), Standing::Usable);
    }

    /// A stamp is past the one before it, and never behind the wall
    /// clock it was taken at.
    #[test]
    fn a_stamp_is_past_the_last_and_not_behind_the_clock(
        last in any::<u64>(),
        now_ms in any::<u64>(),
    ) {
        let stamp = next_stamp(last, now_ms);
        prop_assert!(stamp >= now_ms);
        prop_assert!(stamp > last || last == u64::MAX);
        prop_assert!(stamp >= last);
    }
}
