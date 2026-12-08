//! What a source asked by number reads of a kept reach, over every
//! filing and reach.

use proptest::prelude::*;

use super::within;
use crate::sources::by_number::reach::Reach;
use crate::sources::by_number::source::tests::show;
use crate::sources::Filing;

proptest! {
    #[test]
    fn a_kept_reach_is_read_within_the_part_and_otherwise_whole(
        through in 0u32..5_000,
        asked_to in 0u32..5_000,
        asked_at in 0u64..4_000_000_000,
        lead in 0u32..2_000,
        count in 1u32..2_000,
    ) {
        let reach = Reach { through, asked_to, asked_at };
        let shared = within(&show(Filing::Shared { lead, count }), reach);
        prop_assert_eq!(shared.through, through.min(count));
        prop_assert_eq!((shared.asked_to, shared.asked_at), (asked_to, asked_at));
        prop_assert_eq!(within(&show(Filing::Alone), reach), reach);
    }
}
