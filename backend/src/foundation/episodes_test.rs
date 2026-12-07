//! Kitsu's facts of a show's episodes, read from the pages at hand.

use std::collections::BTreeMap;
use std::num::NonZeroU32;

use super::*;

/// Kitsu's record of one episode.
pub(crate) fn kitsu(
    number: Option<u32>,
    length: Option<u32>,
    airdate: Option<&str>,
) -> KitsuEpisode {
    KitsuEpisode {
        id: number.map_or_else(|| "x".to_string(), |n| format!("e{n}")),
        canonical_title: None,
        season_number: Some(1),
        number,
        relative_number: number,
        length,
        synopsis: None,
        airdate: airdate.map(str::to_string),
        thumbnail: None,
    }
}

/// A page of episodes `from..=to`, each 24 minutes and undated.
fn page(from: u32, to: u32) -> Vec<KitsuEpisode> {
    (from..=to)
        .map(|n| kitsu(Some(n), Some(24), None))
        .collect()
}

fn pages(pages: Vec<(u32, Vec<KitsuEpisode>)>) -> BTreeMap<u32, Vec<KitsuEpisode>> {
    pages.into_iter().collect()
}

#[test]
fn an_episodes_length_and_air_day_are_read_from_its_record() {
    let at_hand = pages(vec![(
        1,
        vec![
            kitsu(Some(1), Some(24), Some("2026-12-07")),
            kitsu(Some(2), Some(23), None),
        ],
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
        vec![kitsu(Some(1), None, None), kitsu(Some(2), Some(0), None)],
    )]);
    let listed = listed(&at_hand, 20);
    assert_eq!(listed.episodes.len(), 2);
    assert!(listed.episodes.iter().all(|e| e.length_minutes.is_none()));
}

#[test]
fn a_date_that_names_no_real_day_is_no_air_day() {
    let at_hand = pages(vec![(
        1,
        vec![
            kitsu(Some(1), Some(24), Some("2026-02-30")),
            kitsu(Some(2), Some(24), Some("2026-12")),
            kitsu(Some(3), Some(24), Some("soon")),
        ],
    )]);
    let listed = listed(&at_hand, 20);
    assert_eq!(listed.episodes.len(), 3);
    assert!(listed.episodes.iter().all(|e| e.aired_on.is_none()));
}

#[test]
fn an_episode_with_no_number_or_number_zero_has_no_facts() {
    let at_hand = pages(vec![(
        1,
        vec![
            kitsu(None, Some(24), None),
            kitsu(Some(0), Some(24), None),
            kitsu(Some(1), Some(24), None),
        ],
    )]);
    let numbers: Vec<u32> = listed(&at_hand, 20)
        .episodes
        .iter()
        .map(|e| e.number)
        .collect();
    assert_eq!(numbers, [1]);
}

#[test]
fn episodes_come_in_the_order_of_their_numbers_each_once() {
    // Two pages kept at different times can overlap once Kitsu has
    // added an episode ahead of them. The earlier page's record is
    // kept.
    let at_hand = pages(vec![
        (
            2,
            vec![
                kitsu(Some(3), Some(30), None),
                kitsu(Some(4), Some(24), None),
            ],
        ),
        (
            1,
            vec![
                kitsu(Some(2), Some(24), None),
                kitsu(Some(1), Some(24), None),
                kitsu(Some(3), Some(24), None),
            ],
        ),
    ]);
    let listed = listed(&at_hand, 3);
    let read: Vec<(u32, u32)> = listed
        .episodes
        .iter()
        .map(|e| (e.number, e.length_minutes.map_or(0, NonZeroU32::get)))
        .collect();
    assert_eq!(read, [(1, 24), (2, 24), (3, 24), (4, 24)]);
}

#[test]
fn a_page_that_is_not_full_ends_the_list() {
    let at_hand = pages(vec![(1, page(1, 20)), (2, page(21, 27))]);
    assert_eq!(listed(&at_hand, 20).end, Some(27));
    // The last page alone says where the list ends.
    let last_only = pages(vec![(3, page(41, 47))]);
    assert_eq!(listed(&last_only, 20).end, Some(47));
}

#[test]
fn only_the_furthest_page_with_episodes_says_where_the_list_ends() {
    // The first page was kept when the show had seven episodes, and
    // the second later, full. The list goes on past both, so the
    // seventh episode is not where it ends.
    let grown = pages(vec![(1, page(1, 7)), (2, page(21, 40))]);
    assert_eq!(listed(&grown, 20).end, None);
    // An empty page kept back then says nothing once a page past it
    // holds episodes.
    let past_it = pages(vec![(1, page(1, 20)), (2, Vec::new()), (3, page(41, 45))]);
    assert_eq!(listed(&past_it, 20).end, Some(45));
    let past_it_and_full = pages(vec![(1, page(1, 20)), (2, Vec::new()), (3, page(41, 60))]);
    assert_eq!(listed(&past_it_and_full, 20).end, None);
}

#[test]
fn the_end_is_the_highest_episode_at_hand_wherever_it_is_listed() {
    // Pages kept at different times need not line up: an episode
    // Kitsu has since moved can sit on the page before the furthest.
    // Where the list is seen to end, its last episode is the highest
    // one at hand, not the furthest page's highest.
    let at_hand = pages(vec![
        (
            1,
            vec![kitsu(Some(1), None, None), kitsu(Some(3), None, None)],
        ),
        (2, vec![kitsu(Some(2), None, None)]),
    ]);
    assert_eq!(listed(&at_hand, 2).end, Some(3));
}

#[test]
fn full_pages_alone_do_not_say_where_the_list_ends() {
    let at_hand = pages(vec![(1, page(1, 20)), (2, page(21, 40))]);
    assert_eq!(listed(&at_hand, 20).end, None);
    assert_eq!(listed(&BTreeMap::new(), 20), Listed::default());
}

#[test]
fn an_empty_page_ends_the_list_at_the_full_page_before_it() {
    // Forty episodes exactly: the third page is empty.
    let at_hand = pages(vec![(2, page(21, 40)), (3, Vec::new())]);
    assert_eq!(listed(&at_hand, 20).end, Some(40));
}

#[test]
fn an_empty_page_alone_says_nothing_of_where_the_list_ends() {
    // The page before it is not at hand, so the last episode is not
    // either.
    let at_hand = pages(vec![(1, page(1, 20)), (3, Vec::new())]);
    assert_eq!(listed(&at_hand, 20).end, None);
    // A show Kitsu lists no episodes for has no last episode.
    let none = pages(vec![(1, Vec::new())]);
    assert_eq!(listed(&none, 20), Listed::default());
}

#[test]
fn records_with_no_number_are_no_last_episode_and_bridge_no_gap() {
    // With no numbered episode at hand there is no last episode.
    let at_hand = pages(vec![(1, vec![kitsu(None, Some(24), None)])]);
    assert_eq!(listed(&at_hand, 20).end, None);
    // And a page of them past a page that is not at hand ends
    // nothing: the second page is missing, so episodes 21 on are
    // unknown, and episode 20 is not where the list is seen to end.
    let past_a_gap = pages(vec![
        (1, page(1, 20)),
        (3, vec![kitsu(None, Some(24), None)]),
    ]);
    assert_eq!(listed(&past_a_gap, 20).end, None);
}

#[test]
fn a_page_missing_between_the_highest_episode_and_the_furthest_page_gives_no_end() {
    // The third page was kept long ago and holds an episode Kitsu
    // has since renumbered. It is not full, so it looks like the
    // list's last page. But the second page is not at hand, and the
    // highest episode at hand, 20, sits before that gap: episodes 21
    // on were never read, and 20 is not where the list ends.
    let numbered_past_a_gap = pages(vec![
        (1, page(1, 20)),
        (3, vec![kitsu(Some(5), Some(24), None)]),
    ]);
    assert_eq!(listed(&numbered_past_a_gap, 20).end, None);
}

#[test]
fn a_last_page_holding_only_an_unnumbered_record_still_ends_the_list_after_the_page_before_it() {
    // Every page from the highest episode's to the furthest is at
    // hand, and the furthest is not full: the list ends, and its last
    // episode is the twentieth. The record Kitsu gives no number is
    // no episode past it.
    let at_hand = pages(vec![
        (1, page(1, 20)),
        (2, vec![kitsu(None, Some(24), None)]),
    ]);
    assert_eq!(listed(&at_hand, 20).end, Some(20));
}

#[test]
fn a_page_before_the_furthest_that_is_not_full_is_a_gap_too() {
    // The first page was kept when the show had seven episodes. The
    // second page holds a record now, so the first has twenty today,
    // and episodes 8 to 20 were never read. The seventh is not where
    // the list ends.
    let short_then = pages(vec![
        (1, page(1, 7)),
        (2, vec![kitsu(None, Some(24), None)]),
    ]);
    assert_eq!(listed(&short_then, 20).end, None);
    // The same of a page kept empty when the list ended before it: a
    // page past it holds a record now, so what it holds today was
    // never read.
    let empty_then = pages(vec![
        (1, page(1, 20)),
        (2, Vec::new()),
        (3, vec![kitsu(None, Some(24), None)]),
    ]);
    assert_eq!(listed(&empty_then, 20).end, None);
    let empty_then_numbered = pages(vec![
        (1, page(1, 20)),
        (2, Vec::new()),
        (3, vec![kitsu(Some(5), Some(24), None)]),
    ]);
    assert_eq!(listed(&empty_then_numbered, 20).end, None);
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
