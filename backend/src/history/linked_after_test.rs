//! Whether a link the user saved came after a watch: read off the wall
//! clock's moments, a link saved while the clock ran ahead included.

use proptest::prelude::*;

use super::guard::linked_after;

#[test]
fn a_link_saved_after_the_watch_was_asked_for_came_after_it() {
    assert!(linked_after(11, 10, 20));
}

#[test]
fn a_link_saved_at_the_watchs_moment_or_before_did_not() {
    assert!(!linked_after(10, 10, 20));
    assert!(!linked_after(9, 10, 20));
}

#[test]
fn a_link_dated_after_now_proves_nothing() {
    // A clock that ran ahead dated it: corrected since, the link would
    // read as later than every watch asked for from then on.
    assert!(!linked_after(30, 10, 20));
    assert!(linked_after(20, 10, 20));
}

proptest! {
    /// A moment past now never counts, whatever the watch's.
    #[test]
    fn a_moment_past_now_never_counts(
        now in 1_577_836_800_000_i64..4_102_444_800_000,
        ahead in 1_i64..400_000_000_000,
        asked in 1_577_836_800_000_i64..4_102_444_800_000,
    ) {
        prop_assert!(!linked_after(now + ahead, asked, now));
    }

    /// Up to now, the link came after the watch exactly when it was
    /// saved later than the watch was asked for, as a row's moment is
    /// read ([`super::guard::watched_after`]).
    #[test]
    fn up_to_now_the_later_moment_decides(
        saved in 1_577_836_800_000_i64..4_102_444_800_000,
        asked in 1_577_836_800_000_i64..4_102_444_800_000,
        past in 0_i64..400_000_000_000,
    ) {
        prop_assert_eq!(linked_after(saved, asked, saved + past), saved > asked);
    }
}
