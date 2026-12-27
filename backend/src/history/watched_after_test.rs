//! Whether a row was watched after a moment: what a watch asks of the
//! history before writing over the row, and the moments it is asked at.

use proptest::prelude::*;

use super::guard::watched_after;
use super::HistoryEntry;

/// A moment past every one the tests name: now, for a row from the past.
const FAR: i64 = 4_102_444_800_000;

fn row(id: &str, watched_at: Option<i64>) -> HistoryEntry {
    HistoryEntry {
        ep_no: "6".into(),
        id: id.into(),
        title: "The Show".into(),
        watched_at,
        kitsu_id: None,
        own_number: true,
    }
}

#[test]
fn a_row_watched_after_the_moment_was() {
    assert!(watched_after(&[row("a", Some(11))], "a", 10, FAR));
}

#[test]
fn a_row_watched_at_the_moment_or_before_was_not() {
    assert!(!watched_after(&[row("a", Some(10))], "a", 10, FAR));
    assert!(!watched_after(&[row("a", Some(9))], "a", 10, FAR));
}

#[test]
fn a_row_with_no_moment_or_no_row_was_not() {
    assert!(!watched_after(&[row("a", None)], "a", 10, FAR));
    assert!(!watched_after(&[], "a", 10, FAR));
}

fn rows() -> impl Strategy<Value = Vec<HistoryEntry>> {
    proptest::collection::vec(
        (
            "[ab]",
            proptest::option::of(1_577_836_800_000_i64..4_102_444_800_000),
        )
            .prop_map(|(id, at)| row(&id, at)),
        0..6,
    )
}

#[test]
fn a_row_dated_after_now_proves_nothing() {
    // A clock that ran ahead wrote it: it cannot show the row was
    // watched after any watch asked for since.
    assert!(!watched_after(&[row("a", Some(30))], "a", 10, 20));
    assert!(watched_after(&[row("a", Some(20))], "a", 10, 20));
}

proptest! {
    #[test]
    fn a_row_dated_after_now_never_counts(
        entries in rows(),
        at in 1_577_836_800_000_i64..4_102_444_800_000,
        now in 1_577_836_800_000_i64..4_102_444_800_000,
    ) {
        let future: Vec<HistoryEntry> = entries
            .into_iter()
            .filter(|e| e.watched_at.is_some_and(|w| w > now))
            .collect();
        prop_assert!(!watched_after(&future, "a", at, now));
    }

    #[test]
    fn other_shows_rows_never_count(
        mut entries in rows(),
        at in 1_577_836_800_000_i64..4_102_444_800_000,
    ) {
        let asked = watched_after(&entries, "a", at, FAR);
        entries.retain(|e| e.id == "a");
        prop_assert_eq!(watched_after(&entries, "a", at, FAR), asked);
        prop_assert!(!watched_after(&entries, "b", at, FAR));
    }

    #[test]
    fn watched_after_a_moment_is_watched_after_every_earlier_one(
        entries in rows(),
        at in 1_577_836_800_000_i64..4_102_444_800_000,
        back in 0_i64..1_000_000,
    ) {
        if watched_after(&entries, "a", at, FAR) {
            prop_assert!(watched_after(&entries, "a", at - back, FAR));
        }
    }

    #[test]
    fn a_moment_at_or_past_every_watch_of_the_row_finds_none(entries in rows()) {
        let latest = entries
            .iter()
            .filter(|e| e.id == "a")
            .filter_map(|e| e.watched_at)
            .max()
            .unwrap_or(0);
        prop_assert!(!watched_after(&entries, "a", latest, FAR));
    }
}

#[test]
fn watches_the_backend_is_asked_for_one_after_another_never_share_a_moment() {
    let path = std::path::Path::new("/nowhere/history");
    let mut last = super::guard::WatchAsked::now(path).at_ms;
    for _ in 0..1_000 {
        let next = super::guard::WatchAsked::now(path).at_ms;
        assert!(next > last, "{next} after {last}");
        last = next;
    }
}

#[test]
fn a_watch_asked_for_in_the_future_is_taken_for_now() {
    let path = std::path::Path::new("/nowhere/history");
    let before = crate::history::now_ms();
    let asked = super::guard::WatchAsked::asked(path, i64::MAX).at_ms;
    assert!(
        asked >= before && asked <= crate::history::now_ms(),
        "{asked}"
    );
}

#[test]
fn a_watch_asked_for_before_the_history_can_record_it_is_taken_for_now() {
    // The history reads a moment only from 2020 on: one before it, or
    // one below zero, would be written as part of the row's title.
    let path = std::path::Path::new("/nowhere/history");
    for at in [i64::MIN, -1, 0, 123, 1_577_836_799_999] {
        let before = crate::history::now_ms();
        let asked = super::guard::WatchAsked::asked(path, at).at_ms;
        assert!(
            asked >= before && asked <= crate::history::now_ms(),
            "{at}: {asked}"
        );
    }
}

proptest! {
    #[test]
    fn a_watch_asked_for_in_the_past_keeps_its_moment(
        at in 1_577_836_800_000_i64..1_790_000_000_000,
    ) {
        let path = std::path::Path::new("/nowhere/history");
        prop_assert_eq!(super::guard::WatchAsked::asked(path, at).at_ms, at);
    }
}

#[test]
fn a_moment_the_backend_gives_is_never_past_the_clock() {
    // A row dated after now proves nothing, so a moment given ahead of
    // the clock would leave the watch it records unable to stand over
    // an older one.
    let path = std::path::Path::new("/nowhere/history");
    for _ in 0..200 {
        let given = super::guard::WatchAsked::now(path).at_ms;
        assert!(given <= crate::history::now_ms(), "{given}");
    }
}

#[test]
fn a_clock_that_does_not_move_is_not_waited_for_past_a_bound() {
    use std::time::Duration;
    // A clock before 1970 reads 0, and one stopped reads the same
    // moment: waited for without end, a handoff would never return.
    assert!(!super::guard::gives(0, 0, Duration::ZERO));
    assert!(super::guard::gives(0, 0, Duration::from_millis(100)));
}

proptest! {
    #[test]
    fn a_later_moment_is_given_at_once(
        last in 0_i64..4_102_444_800_000,
        ahead in 1_i64..1_000_000,
    ) {
        prop_assert!(super::guard::gives(last, last + ahead, std::time::Duration::ZERO));
    }

    #[test]
    fn no_moment_is_waited_for_past_the_bound(
        last in 0_i64..4_102_444_800_000,
        // Behind by no more than a step back: what would be waited for.
        behind in 0_i64..=50,
        waited in 100_u64..10_000,
    ) {
        prop_assert!(super::guard::gives(
            last,
            last - behind,
            std::time::Duration::from_millis(waited)
        ));
    }
}
