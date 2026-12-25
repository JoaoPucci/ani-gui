//! Property coverage for the length check.

use proptest::prelude::*;

use super::*;

fn secs() -> impl Strategy<Value = f64> {
    (0u32..400_000).prop_map(|tenths| f64::from(tenths) / 10.0)
}

proptest! {
    /// `same` does not care which file is named first.
    #[test]
    fn same_is_symmetric(a in secs(), b in secs()) {
        prop_assert_eq!(same(a, b), same(b, a));
    }

    /// Every file is the same length as itself.
    #[test]
    fn a_file_is_the_same_as_itself(a in secs()) {
        prop_assert!(same(a, a));
    }

    /// Kitsu's own length is never far from itself, and a file further
    /// off than a far one, on the same side, is far too.
    #[test]
    fn far_grows_with_distance(minutes in 1u32..300, off in secs(), more in secs()) {
        let kitsu = f64::from(minutes) * 60.0;
        prop_assert!(!far(kitsu, minutes));
        if far(kitsu + off, minutes) {
            prop_assert!(far(kitsu + off + more, minutes));
        }
        if off <= kitsu && far(kitsu - off, minutes) && more <= kitsu - off {
            prop_assert!(far(kitsu - off - more, minutes));
        }
    }

    /// Within four minutes of Kitsu's length a file is never far.
    #[test]
    fn four_minutes_is_never_far(minutes in 1u32..300, off in 0u32..=240, longer in any::<bool>()) {
        let kitsu = f64::from(minutes) * 60.0;
        let file = if longer { kitsu + f64::from(off) } else { (kitsu - f64::from(off)).max(0.0) };
        prop_assert!(!far(file, minutes));
    }
}

proptest! {
    /// What a second file says of a first is decided by the two
    /// questions the check asks, in its order: the same length
    /// confirms, else a second near Kitsu's length replaces, else
    /// nothing.
    #[test]
    fn second_follows_same_then_far(
        mine in proptest::option::of(secs()),
        theirs in proptest::option::of(secs()),
        minutes in 1u32..300,
    ) {
        let expected = match (mine, theirs) {
            (Some(a), Some(b)) if same(a, b) => Second::Confirms,
            (_, Some(b)) if !far(b, minutes) => Second::Replaces,
            _ => Second::SaysNothing,
        };
        prop_assert_eq!(second(mine, theirs, minutes), expected);
    }

    /// A second file never replaces a first it is the same length as.
    #[test]
    fn the_same_length_never_replaces(a in secs(), minutes in 1u32..300) {
        prop_assert_eq!(second(Some(a), Some(a), minutes), Second::Confirms);
    }
}
