//! [`super::checked_as`] over every row and flag state.

use proptest::prelude::*;

proptest! {
    /// With the flag on every row stands; with it off only a positive
    /// whose pick the id checked does not — a negative, which no id
    /// check decides, and a positive the genre screen made both stand.
    #[test]
    fn only_a_positive_checked_by_id_falls_with_the_flag_off(
        available in any::<bool>(),
        id_checked in any::<bool>(),
        on in any::<bool>(),
    ) {
        let stands = super::checked_as(available, id_checked, on);
        prop_assert_eq!(stands, on || !available || !id_checked);
        if on {
            prop_assert!(stands);
        }
        if !id_checked {
            prop_assert!(stands, "a row with no mark stands in either state");
        }
    }
}
