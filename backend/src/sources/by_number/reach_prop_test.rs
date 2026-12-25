//! A kept reach over every moment and count.

use super::*;
use proptest::prelude::*;

proptest! {
    /// A reach that covers a ceiling answers it and vouches for it at
    /// any time; one that does not, only for an hour from its walk,
    /// and it answers only the ceiling it was asked up to.
    #[test]
    fn a_kept_reach_answers_and_vouches_by_cover_or_by_the_hour(
        through in 0u32..50,
        asked_to in 0u32..50,
        asked_at in 1u64..10_000,
        count in proptest::option::of(0u32..50),
        now in 0u64..20_000,
    ) {
        let reach = Reach { through, asked_to, asked_at };
        let recent = asked_at <= now && now - asked_at < REASK_SECS;
        let covers = count.is_some_and(|count| through >= count);
        let asked = count.is_none_or(|count| asked_to >= count);
        prop_assert_eq!(reach.answers(count, now), covers || (asked && recent));
        prop_assert_eq!(reach.vouches(count, now), covers || recent);
    }

    /// Widening never lowers the episode, and the stamp moves only
    /// when a walk ended.
    #[test]
    fn widening_never_lowers_the_episode(
        through in 0u32..50,
        seen in 0u32..50,
        stamp in proptest::option::of((0u32..50, 0u64..10_000)),
    ) {
        let kept = Reach { through, asked_to: 3, asked_at: 7 };
        let next = kept.widened(seen, stamp);
        prop_assert_eq!(next.through, through.max(seen));
        prop_assert_eq!((next.asked_to, next.asked_at), stamp.unwrap_or((3, 7)));
    }
}
