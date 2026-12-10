//! How a settle stands as the play answers it.

use std::cell::Cell;

use proptest::prelude::*;

use super::Settle;

fn any_settle() -> impl Strategy<Value = Settle> {
    prop_oneof![
        Just(Settle::Settled),
        Just(Settle::Ask),
        any::<u64>().prop_map(Settle::Settling),
    ]
}

#[test]
fn a_read_that_landed_while_the_play_resolved_answers_settled() {
    assert_eq!(Settle::Settling(3).answered(|| true), Settle::Settled);
    assert_eq!(Settle::Settling(3).answered(|| false), Settle::Settling(3));
}

proptest! {
    /// Only a settle still reading moves, and only to settled when the
    /// source knows it settled; nothing else asks the source.
    #[test]
    fn only_a_read_still_running_is_asked_again(settle in any_settle(), knows in any::<bool>()) {
        let asked = Cell::new(false);
        let answered = settle.answered(|| {
            asked.set(true);
            knows
        });
        match settle {
            Settle::Settling(_) => {
                prop_assert!(asked.get());
                prop_assert_eq!(answered, if knows { Settle::Settled } else { settle });
            }
            Settle::Settled | Settle::Ask => {
                prop_assert!(!asked.get());
                prop_assert_eq!(answered, settle);
            }
        }
    }
}
