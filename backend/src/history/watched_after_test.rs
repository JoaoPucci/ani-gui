//! Whether a row was watched after a moment: what a watch asks of the
//! history before writing over the row, and the moments it is asked at.

use proptest::prelude::*;

use super::guard::watched_after;
use super::HistoryEntry;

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
    assert!(watched_after(&[row("a", Some(11))], "a", 10));
}

#[test]
fn a_row_watched_at_the_moment_or_before_was_not() {
    assert!(!watched_after(&[row("a", Some(10))], "a", 10));
    assert!(!watched_after(&[row("a", Some(9))], "a", 10));
}

#[test]
fn a_row_with_no_moment_or_no_row_was_not() {
    assert!(!watched_after(&[row("a", None)], "a", 10));
    assert!(!watched_after(&[], "a", 10));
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

proptest! {
    #[test]
    fn other_shows_rows_never_count(
        mut entries in rows(),
        at in 1_577_836_800_000_i64..4_102_444_800_000,
    ) {
        let asked = watched_after(&entries, "a", at);
        entries.retain(|e| e.id == "a");
        prop_assert_eq!(watched_after(&entries, "a", at), asked);
        prop_assert!(!watched_after(&entries, "b", at));
    }

    #[test]
    fn watched_after_a_moment_is_watched_after_every_earlier_one(
        entries in rows(),
        at in 1_577_836_800_000_i64..4_102_444_800_000,
        back in 0_i64..1_000_000,
    ) {
        if watched_after(&entries, "a", at) {
            prop_assert!(watched_after(&entries, "a", at - back));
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
        prop_assert!(!watched_after(&entries, "a", latest));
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

proptest! {
    #[test]
    fn a_watch_asked_for_in_the_past_keeps_its_moment(
        at in 0_i64..1_577_836_800_000,
    ) {
        let path = std::path::Path::new("/nowhere/history");
        prop_assert_eq!(super::guard::WatchAsked::asked(path, at).at_ms, at);
    }
}
