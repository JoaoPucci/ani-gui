//! Kitsu's facts of a show's episodes, read from the pages at hand.
//!
//! Every page here is made the way the app makes one: Kitsu's rows
//! as Kitsu would serve them, put through the parser that keeps a
//! page. A row with neither a title nor an air date is one the
//! parser drops, so a page is whatever is left of it, and the count
//! of rows served is known only for a page the catalogue's own read
//! fetched ([`fetched`]) and not for one another reader kept
//! ([`kept`]).

use std::collections::BTreeMap;
use std::num::NonZeroU32;

use super::*;

/// One of Kitsu's rows for an episode, as it serves it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct Row {
    pub number: Option<u32>,
    pub title: bool,
    pub minutes: Option<u32>,
    pub airdate: Option<&'static str>,
}

impl Row {
    /// Episode `number`, with a title, 24 minutes, undated.
    pub(crate) fn titled(number: u32) -> Self {
        Self {
            number: Some(number),
            title: true,
            minutes: Some(24),
            airdate: None,
        }
    }

    /// Episode `number`, with no title, dated `airdate`.
    pub(crate) fn dated(number: u32, airdate: &'static str) -> Self {
        Self {
            title: false,
            airdate: Some(airdate),
            ..Self::titled(number)
        }
    }

    /// Episode `number` with neither a title nor an air date: the
    /// row the parser drops.
    pub(crate) fn bare(number: u32) -> Self {
        Self {
            title: false,
            ..Self::titled(number)
        }
    }

    /// A row with a title and no number.
    pub(crate) fn unnumbered() -> Self {
        Self {
            number: None,
            ..Self::titled(0)
        }
    }

    pub(crate) fn minutes(self, minutes: Option<u32>) -> Self {
        Self { minutes, ..self }
    }
}

/// Kitsu's answer for a page holding `rows`.
pub(crate) fn body(rows: &[Row]) -> Vec<u8> {
    let data: Vec<_> = rows
        .iter()
        .enumerate()
        .map(|(at, row)| {
            serde_json::json!({
                "id": format!("r{at}"),
                "type": "episodes",
                "attributes": {
                    "canonicalTitle": row.title.then_some("A title"),
                    "seasonNumber": 1,
                    "number": row.number,
                    "relativeNumber": row.number,
                    "length": row.minutes,
                    "synopsis": null,
                    "airdate": row.airdate,
                    "thumbnail": null,
                },
            })
        })
        .collect();
    serde_json::json!({ "data": data }).to_string().into_bytes()
}

/// The page of `rows` as the catalogue's own read holds it: what the
/// parser keeps of it, and how many rows Kitsu served.
pub(crate) fn fetched(rows: &[Row]) -> Page {
    let page = crate::meta::kitsu::parse_episodes_page(&body(rows)).expect("a page");
    Page {
        kept: page.episodes,
        served: Some(page.served),
    }
}

/// The page of `rows` as another reader kept it: what the parser
/// keeps of it, and nothing of how many rows there were.
pub(crate) fn kept(rows: &[Row]) -> Page {
    Page {
        served: None,
        ..fetched(rows)
    }
}

/// Episodes `from..=to`, each with a title.
fn run(from: u32, to: u32) -> Vec<Row> {
    (from..=to).map(Row::titled).collect()
}

/// [`run`] with episode `without` served bare.
fn run_without(from: u32, to: u32, without: u32) -> Vec<Row> {
    (from..=to)
        .map(|n| {
            if n == without {
                Row::bare(n)
            } else {
                Row::titled(n)
            }
        })
        .collect()
}

fn pages(pages: Vec<(u32, Page)>) -> BTreeMap<u32, Page> {
    pages.into_iter().collect()
}

fn end(at_hand: Vec<(u32, Page)>, page_size: usize) -> Option<u32> {
    listed(&pages(at_hand), page_size).end
}

#[test]
fn an_episodes_length_and_air_day_are_read_from_its_record() {
    let at_hand = pages(vec![(
        1,
        kept(&[
            Row::dated(1, "2026-12-07"),
            Row::titled(2).minutes(Some(23)),
        ]),
    )]);
    let listed = listed(&at_hand, 20);
    assert_eq!(
        listed.episodes,
        [
            EpisodeFacts {
                number: 1,
                length_minutes: NonZeroU32::new(24),
                aired_on: Some(20_794),
            },
            EpisodeFacts {
                number: 2,
                length_minutes: NonZeroU32::new(23),
                aired_on: None,
            },
        ]
    );
}

#[test]
fn a_length_kitsu_does_not_give_is_absent_and_so_is_a_zero() {
    let at_hand = pages(vec![(
        1,
        kept(&[
            Row::titled(1).minutes(None),
            Row::titled(2).minutes(Some(0)),
        ]),
    )]);
    let listed = listed(&at_hand, 20);
    assert_eq!(listed.episodes.len(), 2);
    assert!(listed.episodes.iter().all(|e| e.length_minutes.is_none()));
}

#[test]
fn a_date_that_names_no_real_day_is_no_air_day() {
    let at_hand = pages(vec![(
        1,
        kept(&[
            Row::dated(1, "2026-02-30"),
            Row::dated(2, "2026-12"),
            Row::dated(3, "soon"),
        ]),
    )]);
    let listed = listed(&at_hand, 20);
    assert_eq!(listed.episodes.len(), 3);
    assert!(listed.episodes.iter().all(|e| e.aired_on.is_none()));
}

#[test]
fn an_episode_with_no_number_or_number_zero_has_no_facts() {
    let at_hand = pages(vec![(
        1,
        kept(&[Row::unnumbered(), Row::titled(0), Row::titled(1)]),
    )]);
    let numbers: Vec<u32> = listed(&at_hand, 20)
        .episodes
        .iter()
        .map(|e| e.number)
        .collect();
    assert_eq!(numbers, [1]);
}

#[test]
fn a_row_the_parser_drops_is_no_episode_at_hand() {
    let at_hand = pages(vec![(
        1,
        fetched(&[Row::titled(1), Row::bare(2), Row::titled(3)]),
    )]);
    let numbers: Vec<u32> = listed(&at_hand, 20)
        .episodes
        .iter()
        .map(|e| e.number)
        .collect();
    assert_eq!(numbers, [1, 3]);
}

#[test]
fn episodes_come_in_the_order_of_their_numbers_each_once() {
    // Two pages kept at different times can overlap once Kitsu has
    // added an episode ahead of them. The record kept is that of
    // the page nearer the front of the list.
    let at_hand = pages(vec![
        (2, kept(&[Row::titled(3).minutes(Some(30)), Row::titled(4)])),
        (1, kept(&[Row::titled(2), Row::titled(1), Row::titled(3)])),
    ]);
    let listed = listed(&at_hand, 3);
    let read: Vec<(u32, u32)> = listed
        .episodes
        .iter()
        .map(|e| (e.number, e.length_minutes.map_or(0, NonZeroU32::get)))
        .collect();
    assert_eq!(read, [(1, 24), (2, 24), (3, 24), (4, 24)]);
}

// Where Kitsu's list ends. The cases, by what a page at hand can be:
// served short with every row kept; served full with every row kept;
// served with a row dropped, at its head, middle or tail; served
// empty; held with no count of what was served.

#[test]
fn a_page_kitsu_served_short_with_every_row_kept_ends_the_list() {
    let both = vec![(1, fetched(&run(1, 20))), (2, fetched(&run(21, 27)))];
    assert_eq!(end(both, 20), Some(27));
    // The last page alone says where the list ends.
    assert_eq!(end(vec![(3, fetched(&run(41, 47)))], 20), Some(47));
}

#[test]
fn a_page_served_full_with_every_row_kept_does_not_end_the_list() {
    assert_eq!(end(vec![(1, fetched(&run(1, 20)))], 20), None);
    let two = vec![(1, fetched(&run(1, 20))), (2, fetched(&run(21, 40)))];
    assert_eq!(end(two, 20), None);
    assert_eq!(listed(&BTreeMap::new(), 20), Listed::default());
}

#[test]
fn a_full_page_with_a_row_dropped_is_not_a_short_page() {
    // Kitsu served twenty rows and the parser kept nineteen. The
    // list goes on past the twentieth: nineteen rows at hand is not
    // Kitsu's list ending here, wherever on the page the dropped row
    // stood.
    for dropped in [1, 12, 20] {
        let first = fetched(&run_without(1, 20, dropped));
        assert_eq!(first.kept.len(), 19);
        assert_eq!(end(vec![(1, first)], 20), None, "row {dropped} dropped");
    }
}

#[test]
fn a_short_page_with_a_row_dropped_gives_no_end() {
    // Kitsu's list does end on this page: it served seven rows. But
    // one of them was dropped, and a kept page does not say where a
    // dropped row stood. It may be the eighth episode, undated and
    // untitled as an episode about to air is, so the highest episode
    // kept is not known to be the last Kitsu lists.
    for dropped in [1, 4, 7] {
        let last = fetched(&run_without(1, 7, dropped));
        assert_eq!(last.served, Some(7));
        assert_eq!(end(vec![(1, last)], 20), None, "row {dropped} dropped");
    }
}

#[test]
fn a_page_served_empty_does_not_make_the_page_before_it_the_last() {
    // Forty episodes exactly, and a play past them read the third
    // page: nothing. That was so when the third page was read. The
    // second may have been read before or since, and a list that
    // grew in between is not told apart from one that did not.
    let at_hand = vec![(2, fetched(&run(21, 40))), (3, fetched(&[]))];
    assert_eq!(end(at_hand, 20), None);
    assert_eq!(end(vec![(3, fetched(&[]))], 20), None);
    // A show Kitsu lists no episodes for has no last episode.
    assert_eq!(
        listed(&pages(vec![(1, fetched(&[]))]), 20),
        Listed::default()
    );
}

#[test]
fn a_page_served_empty_is_passed_over_for_the_pages_before_it() {
    // The list ends on the second page, and the third was read too.
    let at_hand = vec![
        (1, fetched(&run(1, 20))),
        (2, fetched(&run(21, 27))),
        (3, fetched(&[])),
    ];
    assert_eq!(end(at_hand, 20), Some(27));
    // One read empty back when the list was shorter says nothing
    // once a page past it holds rows.
    let grown = vec![
        (1, fetched(&run(1, 20))),
        (2, fetched(&[])),
        (3, fetched(&run(41, 45))),
    ];
    assert_eq!(end(grown, 20), Some(45));
}

#[test]
fn a_page_held_with_no_count_of_what_kitsu_served_ends_nothing() {
    // The same pages that end the list above, kept by a reader that
    // recorded no count: seven rows kept may be twenty served.
    let both = vec![(1, kept(&run(1, 20))), (2, kept(&run(21, 27)))];
    assert_eq!(end(both, 20), None);
    assert_eq!(end(vec![(3, kept(&run(41, 47)))], 20), None);
    // An empty page with no count may be twenty rows, all dropped.
    // It is then the furthest page that may hold rows, and it says
    // nothing.
    let then_empty = vec![(1, fetched(&run(1, 7))), (2, kept(&[]))];
    assert_eq!(end(then_empty, 20), None);
}

#[test]
fn the_count_is_needed_only_on_the_last_page() {
    // The first page has no count. The highest episode at hand and
    // the end of the list are both on the second, which has one.
    let at_hand = vec![(1, kept(&run(1, 20))), (2, fetched(&run(21, 27)))];
    assert_eq!(end(at_hand, 20), Some(27));
    // Nor does a row dropped before the last page hide an episode
    // past its highest: Kitsu serves the rows in the order of their
    // numbers, so a row of an earlier page is no later episode.
    let dropped_before = vec![
        (1, fetched(&run_without(1, 20, 9))),
        (2, fetched(&run(21, 27))),
    ];
    assert_eq!(end(dropped_before, 20), Some(27));
    // Nor a first page read when the show had seven episodes: the
    // second page was read at one moment, and at that moment the
    // list ended on it at episode 27.
    let short_then = vec![(1, fetched(&run(1, 7))), (2, fetched(&run(21, 27)))];
    assert_eq!(end(short_then, 20), Some(27));
    // The same holds where an earlier page holds the highest
    // episode too. Episode 20 stood on the first page when that was
    // read and stands on the second now, which is short and whole.
    // The first page is not asked for a count, nor whether every
    // row of it was kept.
    let on_both = vec![(1, kept(&run(1, 20))), (2, fetched(&[Row::titled(20)]))];
    assert_eq!(end(on_both, 20), Some(20));
    let on_both_and_dropped = vec![
        (1, fetched(&run_without(1, 20, 9))),
        (2, fetched(&[Row::titled(20)])),
    ];
    assert_eq!(end(on_both_and_dropped, 20), Some(20));
}

#[test]
fn a_page_with_every_row_dropped_is_not_a_page_served_empty() {
    // The second page was served one row, which the parser dropped.
    // Nothing of it is kept, and it is still the furthest page that
    // held rows: the list goes on to it, and the first page, short
    // when it was read, is not where the list ends.
    let at_hand = vec![(1, fetched(&run(1, 7))), (2, fetched(&[Row::bare(21)]))];
    assert_eq!(end(at_hand, 20), None);
}

#[test]
fn a_count_of_fewer_rows_than_are_kept_is_no_count() {
    // A count below the rows kept was recorded for some other
    // writing of the page. Here it says none were served, of a page
    // with a row kept. Taken at its word the page would be passed
    // over as served empty, and the first page, short when it was
    // read, would end the list at 7. It is a page with no count
    // instead, the furthest that may hold rows, and it ends nothing.
    let none_of_one = Page {
        served: Some(0),
        ..fetched(&[Row::unnumbered()])
    };
    let at_hand = vec![(1, fetched(&run(1, 7))), (2, none_of_one)];
    assert_eq!(end(at_hand, 20), None);
    let fewer = Page {
        served: Some(5),
        ..fetched(&run(1, 7))
    };
    assert_eq!(end(vec![(1, fewer)], 20), None);
}

#[test]
fn a_count_of_more_rows_than_a_page_holds_ends_nothing() {
    // Whatever such a count is, it is not a page served short.
    let more = Page {
        served: Some(21),
        ..fetched(&run(1, 7))
    };
    assert_eq!(end(vec![(1, more)], 20), None);
}

#[test]
fn only_the_furthest_page_with_rows_says_where_the_list_ends() {
    // The first page was read when the show had seven episodes, and
    // the second later, full. The list goes on past both, so the
    // seventh episode is not where it ends.
    let grown = vec![(1, fetched(&run(1, 7))), (2, fetched(&run(21, 40)))];
    assert_eq!(end(grown, 20), None);
}

#[test]
fn an_episode_on_another_page_than_the_last_is_not_said_to_be_the_end() {
    // Pages read at different times need not line up. Each of these
    // was read whole, and the furthest is short, but the highest
    // episode at hand is not on it. The page it is on was read at
    // some other time and is only what the list was then.
    let at_hand = vec![
        (1, fetched(&[Row::titled(1), Row::titled(3)])),
        (2, fetched(&[Row::titled(2)])),
    ];
    assert_eq!(end(at_hand, 2), None);
    // Nineteen episodes and two rows with no number, the first page
    // read then: full, every row kept. Episode 20 was added since,
    // which moved both unnumbered rows to the second page, read
    // now. Nothing at hand is episode 20, and 19 is not the end.
    let mut then = run(1, 19);
    then.push(Row::unnumbered());
    let grown = vec![
        (1, fetched(&then)),
        (2, fetched(&[Row::unnumbered(), Row::unnumbered()])),
    ];
    assert_eq!(end(grown, 20), None);
}

#[test]
fn rows_with_no_number_are_no_last_episode() {
    // With no numbered episode at hand there is no last episode.
    assert_eq!(end(vec![(1, fetched(&[Row::unnumbered()]))], 20), None);
    // A last page holding only a row with no number has no episode
    // on it to end the list at, whatever the page before it holds.
    let after_a_full_page = vec![
        (1, fetched(&run(1, 20))),
        (2, fetched(&[Row::unnumbered()])),
    ];
    assert_eq!(end(after_a_full_page, 20), None);
    let past_a_gap = vec![
        (1, fetched(&run(1, 20))),
        (3, fetched(&[Row::unnumbered()])),
    ];
    assert_eq!(end(past_a_gap, 20), None);
    // Beside the last episode on the last page, such a row changes
    // nothing.
    let beside = vec![(2, fetched(&[Row::titled(21), Row::unnumbered()]))];
    assert_eq!(end(beside, 20), Some(21));
}

#[test]
fn the_last_page_has_to_be_whole_and_hold_the_highest_episode_at_hand() {
    // A row of the last page was dropped: it may be an episode past
    // the highest kept.
    let dropped_last = vec![
        (1, fetched(&run(1, 20))),
        (2, fetched(&[Row::titled(21), Row::bare(22)])),
    ];
    assert_eq!(end(dropped_last, 20), None);
    // The last page is whole and ends at episode 5, and a page
    // before it holds a higher one: the two were not read from the
    // same list.
    let higher_before = vec![(1, fetched(&run(1, 20))), (3, fetched(&[Row::titled(5)]))];
    assert_eq!(end(higher_before, 20), None);
}

#[test]
fn the_page_holding_an_episode_counts_twenty_to_a_page() {
    assert_eq!(page_holding(1, 20), Some(1));
    assert_eq!(page_holding(20, 20), Some(1));
    assert_eq!(page_holding(21, 20), Some(2));
    assert_eq!(page_holding(1100, 20), Some(55));
    assert_eq!(page_holding(0, 20), None);
    assert_eq!(page_holding(5, 0), None);
    assert_eq!(page_holding(u32::MAX, 1), Some(u32::MAX));
}

#[test]
fn a_later_page_alone_tells_a_list_numbered_on_from_a_list_from_1() {
    // Twenty-four counted, twenty rows to a page. Numbered on from 25,
    // Kitsu's second page holds 45 to 48; from 1, it holds 21 to 24.
    let page = |numbers: std::ops::RangeInclusive<u32>| {
        let rows: Vec<Row> = numbers.map(Row::titled).collect();
        BTreeMap::from([(2, kept(&rows))])
    };
    assert!(numbered_on(&page(45..=48), 20, Some(24)));
    assert!(!numbered_on(&page(21..=24), 20, Some(24)));
    // Kitsu's first page says it exactly: a list starting on its count.
    let first = BTreeMap::from([(1, kept(&(13..=25).map(Row::titled).collect::<Vec<_>>()))]);
    assert!(numbered_on(&first, 20, Some(13)));
    assert!(!numbered_on(&first, 20, Some(14)));
    assert!(!numbered_on(&first, 20, None));
}
