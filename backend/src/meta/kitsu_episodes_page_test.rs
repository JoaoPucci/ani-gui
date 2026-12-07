//! A page of Kitsu's episodes says how many rows Kitsu served on it.
//!
//! The parser drops a row Kitsu gives neither a title nor an air
//! date, wherever on the page it stands. What is left is shorter
//! than what was served, so the count of what is left says nothing
//! of whether Kitsu's list goes on. The count of what was served
//! does, and it is read off the same answer.

use proptest::prelude::*;

use super::*;

const EPISODES_FIXTURE: &[u8] =
    include_bytes!("../../../tests/fixtures/kitsu/episodes_one_piece.json");

/// One of Kitsu's rows: its number, and whether it has a title and
/// an air date.
fn row(number: u32, title: bool, dated: bool) -> serde_json::Value {
    serde_json::json!({
        "id": format!("e{number}"),
        "type": "episodes",
        "attributes": {
            "canonicalTitle": title.then(|| format!("Episode {number}")),
            "number": number,
            "airdate": dated.then_some("2026-12-07"),
        },
    })
}

fn body(rows: &[serde_json::Value]) -> Vec<u8> {
    serde_json::json!({ "data": rows }).to_string().into_bytes()
}

fn numbers(page: &EpisodesPage) -> Vec<u32> {
    page.episodes.iter().filter_map(|e| e.number).collect()
}

#[test]
fn a_page_with_every_row_kept_was_served_as_many_as_it_holds() {
    let page = parse_episodes_page(EPISODES_FIXTURE).expect("parses");
    assert_eq!(page.served, 12);
    assert_eq!(page.episodes.len(), 12);
}

#[test]
fn a_row_dropped_at_the_head_the_middle_or_the_tail_is_still_counted_as_served() {
    let bare = |n| row(n, false, false);
    let real = |n| row(n, true, true);
    let head = parse_episodes_page(&body(&[bare(1), real(2), real(3)])).expect("parses");
    assert_eq!((head.served, numbers(&head)), (3, vec![2, 3]));
    let middle = parse_episodes_page(&body(&[real(1), bare(2), real(3)])).expect("parses");
    assert_eq!((middle.served, numbers(&middle)), (3, vec![1, 3]));
    let tail = parse_episodes_page(&body(&[real(1), real(2), bare(3)])).expect("parses");
    assert_eq!((tail.served, numbers(&tail)), (3, vec![1, 2]));
}

#[test]
fn a_page_of_nothing_but_dropped_rows_was_served_all_the_same() {
    let page =
        parse_episodes_page(&body(&[row(1, false, false), row(2, false, false)])).expect("parses");
    assert_eq!(page.served, 2);
    assert_eq!(page.episodes, []);
}

#[test]
fn a_page_past_the_end_of_the_list_was_served_nothing() {
    let page = parse_episodes_page(&body(&[])).expect("parses");
    assert_eq!(page.served, 0);
    assert_eq!(page.episodes, []);
}

#[test]
fn a_body_that_is_no_page_is_refused() {
    let refused = parse_episodes_page(b"<html>not json</html>");
    assert!(matches!(refused, Err(AniError::ParseFailed { .. })));
}

proptest! {
    /// Every row counts as served, the episodes are the ones the
    /// older reader keeps, and no more are kept than were served.
    #[test]
    fn served_counts_every_row_and_the_episodes_are_the_ones_kept_before(
        rows in proptest::collection::vec((1u32..60, any::<bool>(), any::<bool>()), 0..25),
    ) {
        let rows: Vec<_> = rows.iter().map(|(n, title, dated)| row(*n, *title, *dated)).collect();
        let body = body(&rows);
        let page = parse_episodes_page(&body).expect("parses");
        prop_assert_eq!(page.served, rows.len());
        prop_assert!(page.episodes.len() <= page.served);
        prop_assert_eq!(page.episodes, parse_episodes_response(&body).expect("parses"));
    }
}
