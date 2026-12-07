//! Property coverage for the year read off a start date.

use proptest::prelude::*;

use super::*;

proptest! {
    /// Any date that opens with four digits naming a year past zero
    /// gives that year, whatever follows.
    #[test]
    fn four_leading_digits_are_the_year(y in 1u32..=9999, rest in "[ -~]{0,12}") {
        prop_assert_eq!(year(&format!("{y:04}{rest}")), Some(y));
    }

    /// A date whose first four characters are not all digits gives
    /// no year, and nothing panics on any text.
    #[test]
    fn anything_else_gives_no_year(start in "\\PC{0,12}") {
        let leading: Vec<char> = start.chars().take(4).collect();
        let dated = leading.len() == 4 && leading.iter().all(char::is_ascii_digit);
        if !dated {
            prop_assert_eq!(year(&start), None);
        }
    }
}
