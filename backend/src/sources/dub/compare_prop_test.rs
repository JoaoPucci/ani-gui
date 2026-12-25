//! Properties of the verdict the same-source comparison reaches from
//! what each of its steps found.

use super::compare::decide;
use super::Verdict;
use proptest::prelude::*;

proptest! {
    #[test]
    fn layouts_cut_differently_are_a_dub_whatever_else(same_at in proptest::collection::vec(any::<bool>(), 0..3)) {
        prop_assert_eq!(decide(false, &same_at), Verdict::Real);
    }

    #[test]
    fn a_different_segment_at_a_third_is_a_dub(rest in proptest::collection::vec(any::<bool>(), 0..2)) {
        let mut same_at = vec![false];
        same_at.extend(rest);
        prop_assert_eq!(decide(true, &same_at), Verdict::Real);
    }

    #[test]
    fn only_both_positions_the_same_convict(third in any::<bool>(), two_thirds in any::<bool>()) {
        let found = decide(true, &[third, two_thirds]);
        prop_assert_eq!(found == Verdict::SameAsSub, third && two_thirds);
        if third && !two_thirds {
            prop_assert_eq!(found, Verdict::Unknown);
        }
    }

    #[test]
    fn a_comparison_stopped_short_says_nothing_unless_it_already_differed(
        same_at in proptest::collection::vec(Just(true), 0..2)
    ) {
        prop_assert_eq!(decide(true, &same_at), Verdict::Unknown);
    }
}
