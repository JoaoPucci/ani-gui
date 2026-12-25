//! Properties of what a source holds with its notes taken out.

use proptest::prelude::*;

use super::*;

fn holding() -> impl Strategy<Value = Holdings> {
    (
        proptest::option::of(0u32..40),
        proptest::collection::vec(0u32..50, 0..8),
        any::<bool>(),
    )
        .prop_map(|(reach, absent, extra)| Holdings {
            reach,
            absent,
            extras: if extra {
                vec!["1.5".to_string()]
            } else {
                Vec::new()
            },
            versions: Vec::new(),
        })
}

proptest! {
    /// An episode is held after the notes are taken out exactly when it
    /// was held before and is not noted.
    #[test]
    fn held_after_is_held_before_and_not_noted(
        held in holding(),
        noted in proptest::collection::vec(0u32..50, 0..8),
        episode in 0u32..50,
    ) {
        let after = held.clone().taken_out(&noted);
        prop_assert_eq!(after.holds(episode), held.holds(episode) && !noted.contains(&episode));
        prop_assert_eq!(after.reach, held.reach);
        prop_assert_eq!(&after.extras, &held.extras);
    }

    /// Noted out is holding something counted, no extra, and not one of
    /// its episodes held.
    #[test]
    fn noted_out_is_nothing_held_left_to_play(held in holding()) {
        let expected = held.extras.is_empty()
            && held.reach.is_some_and(|reach| reach >= 1 && (1..=reach).all(|e| !held.holds(e)));
        prop_assert_eq!(held.noted_out(), expected);
    }
}
