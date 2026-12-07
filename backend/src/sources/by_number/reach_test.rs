//! What a kept reach answers, and how it moves.

use super::*;

const AT: u64 = 1_000;

fn reach(through: u32, asked_to: u32, asked_at: u64) -> Reach {
    Reach {
        through,
        asked_to,
        asked_at,
    }
}

#[test]
fn a_reach_asked_within_the_hour_up_to_the_ceiling_answers_it() {
    let reach = reach(8, 9, AT);
    assert!(reach.answers(Some(9), AT + REASK_SECS - 1));
    assert!(!reach.answers(Some(9), AT + REASK_SECS), "an hour on");
    assert!(!reach.answers(Some(10), AT + 1), "an episode aired since");
    assert!(reach.answers(Some(8), 9_999_999), "covered: nothing to ask");
    // A clock set back does not make an old ask a recent one for good.
    assert!(!reach.answers(Some(9), AT - 1));
}

#[test]
fn with_no_ceiling_only_a_walk_that_ended_within_the_hour_answers() {
    assert!(reach(8, 9, AT).answers(None, AT + REASK_SECS - 1));
    assert!(!reach(8, 9, AT).answers(None, AT + REASK_SECS));
    // Seen in a play, never walked: nothing says where it ends.
    assert!(!reach(8, 0, 0).answers(None, AT));
}

#[test]
fn a_reach_vouches_for_a_ceiling_it_covers_or_was_just_asked_about() {
    let reach = reach(8, 9, AT);
    assert!(reach.vouches(Some(8), 9_999_999));
    assert!(reach.vouches(Some(14), AT + REASK_SECS - 1));
    assert!(reach.vouches(None, AT + REASK_SECS - 1));
    assert!(!reach.vouches(Some(9), AT + REASK_SECS));
    assert!(!reach.vouches(None, AT + REASK_SECS));
    // A reach nobody walked was not asked at the epoch.
    assert!(!Reach::default().vouches(Some(1), 5));
    assert!(!Reach::default().answers(Some(1), 5));
    assert!(Reach::default().answers(Some(0), 5));
}

#[test]
fn a_reach_only_widens() {
    let kept = reach(9, 9, 50);
    // A later walk that reached less, and ended, keeps the episode and
    // takes the new stamp.
    assert_eq!(kept.widened(8, Some((10, 99))), reach(9, 10, 99));
    // One that was cut keeps the stamp it had.
    assert_eq!(kept.widened(4, None), kept);
    assert_eq!(kept.widened(11, None).through, 11);
}

#[test]
fn a_ceiling_is_asked_up_to_its_count() {
    use crate::sources::Ceiling;
    assert_eq!(asked_up_to(Ceiling::Count(12)), Some(12));
    assert_eq!(asked_up_to(Ceiling::Hint(7)), Some(7));
    assert_eq!(asked_up_to(Ceiling::Unknown), None);
}
