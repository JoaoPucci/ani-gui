//! [`super::scoped`]: a guessed card's watch is kept apart from a play
//! of the same show, and from another card's, and a play no card
//! guessed keeps the released key.

use proptest::prelude::*;

use super::scoped;

proptest! {
    #[test]
    fn a_play_no_card_guessed_keeps_its_key(key in ".{0,40}") {
        prop_assert_eq!(scoped(key.clone(), None), key);
    }

    #[test]
    fn a_guessed_cards_key_is_its_own(key in ".{0,40}", row in ".{1,30}", other in ".{1,30}") {
        let card = scoped(key.clone(), Some(&row));
        prop_assert_ne!(&card, &key);
        prop_assert!(card.starts_with(&key));
        if other != row {
            prop_assert_ne!(card, scoped(key, Some(&other)));
        }
    }

    #[test]
    fn keys_of_other_plays_stay_apart_under_a_card(
        a in ".{0,40}", b in ".{0,40}", row in ".{1,30}"
    ) {
        prop_assume!(a != b);
        prop_assert_ne!(scoped(a, Some(&row)), scoped(b, Some(&row)));
    }
}
