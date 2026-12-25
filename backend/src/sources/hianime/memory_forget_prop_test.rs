//! Properties of what a gone guess may forget.

use proptest::prelude::*;

use super::*;
use crate::sources::registry::hianime::memory::Copy;

fn extras() -> impl Strategy<Value = Vec<Extra>> {
    proptest::collection::vec(
        (prop_oneof![Just("12.5"), Just("6.5"), Just("0")], 1u32..20),
        0..4,
    )
    .prop_map(|extras| {
        extras
            .into_iter()
            .map(|(label, slot)| Extra {
                label: label.to_string(),
                slot,
                appended: false,
            })
            .collect()
    })
}

proptest! {
    /// A guess answers for the extra at the row it was guessed by, in
    /// the copy it was guessed for: every extra a copy lists is still
    /// there, the same extra at a row the copy does not list it at is
    /// not, and another copy listing it there does not count.
    #[test]
    fn an_extra_is_still_where_it_was_guessed_only_at_its_row_in_its_copy(
        own in extras(),
        other in extras(),
        moved_by in 1u32..20,
    ) {
        let kept = Listing {
            copies: vec![
                Copy { key: "a".to_string(), extras: own.clone(), ..Copy::default() },
                Copy { key: "b".to_string(), extras: other.clone(), ..Copy::default() },
            ],
            ..Listing::default()
        };
        for extra in &own {
            prop_assert!(still_at(&kept, "a", extra));
            let moved = Extra { slot: extra.slot + moved_by, ..extra.clone() };
            let listed_there = own
                .iter()
                .any(|e| e.label == moved.label && e.slot == moved.slot);
            prop_assert_eq!(still_at(&kept, "a", &moved), listed_there);
        }
        for extra in &other {
            let in_own = own
                .iter()
                .any(|e| e.label == extra.label && e.slot == extra.slot);
            prop_assert_eq!(still_at(&kept, "a", extra), in_own);
        }
    }
}
