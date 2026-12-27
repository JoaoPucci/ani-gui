//! Property coverage for Kitsu's facts of a show's episodes.
//!
//! Some hold of any pages at all. The rest are held against lists
//! made here: a list of rows is written first and the pages at hand
//! are cut from it the way the app would hold them.
//! `the_end_said_is_the_end_of_the_list_the_pages_were_cut_from`
//! says when an end is shown in the rule's own terms, read off the
//! list instead of off the pages.
//! `an_end_said_was_the_end_of_the_list_when_its_last_page_was_read`
//! holds an end said against what the list was when its furthest
//! page was served, and restates none of the rule.

use std::collections::BTreeMap;

use super::tests::{fetched, kept, Row};
use super::*;
use proptest::prelude::*;

const PAGE: usize = 5;

/// A page's place, or an episode's number, as a count.
fn at(n: u32) -> usize {
    usize::try_from(n).expect("a small number")
}

/// The page episode `number` of a list sits on, counted from 1, when
/// the list numbers its rows from 1 in order.
fn page_of(number: u32) -> u32 {
    u32::try_from((at(number) - 1) / PAGE + 1).expect("a page")
}

/// One row, any of the kinds Kitsu serves: numbered or not, with a
/// title or not, a length or none (zero among them), a date or none
/// (some of them not dates). Some are rows the parser drops.
fn row() -> impl Strategy<Value = Row> {
    (
        proptest::option::of(0u32..40),
        any::<bool>(),
        proptest::option::of(0u32..60),
        proptest::option::of(prop_oneof![
            Just("2026-12-07"),
            Just("2026-01-01"),
            Just("2026-02-30"),
            Just("2026"),
        ]),
    )
        .prop_map(|(number, title, minutes, airdate)| Row {
            number,
            title,
            minutes,
            airdate,
        })
}

/// Pages at hand, of any rows: any of the first six, each holding up
/// to a page of rows, with the count of rows served or without.
fn any_pages() -> impl Strategy<Value = BTreeMap<u32, Page>> {
    let page = (proptest::collection::vec(row(), 0..=PAGE), any::<bool>())
        .prop_map(|(rows, counted)| if counted { fetched(&rows) } else { kept(&rows) });
    proptest::collection::btree_map(1u32..7, page, 0..5)
}

/// How a page of a list is at hand.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Held {
    /// Not at hand.
    No,
    /// Kept by a reader that recorded no count.
    Kept,
    /// Fetched by the catalogue's read, the count recorded.
    Fetched,
}

fn held() -> impl Strategy<Value = Held> {
    prop_oneof![
        1 => Just(Held::No),
        1 => Just(Held::Kept),
        4 => Just(Held::Fetched),
    ]
}

/// A list as Kitsu holds one: episodes 1 to `numbered` in order, then
/// `trailing` rows with no number. `bare` says which rows have
/// neither a title nor a date, by their place from 0.
#[derive(Debug, Clone)]
struct List {
    numbered: u32,
    trailing: usize,
    bare: Vec<bool>,
}

impl List {
    fn rows(&self) -> Vec<Row> {
        let numbered = (1..=self.numbered).map(Row::titled);
        let trailing = std::iter::repeat_with(Row::unnumbered).take(self.trailing);
        numbered
            .chain(trailing)
            .zip(self.bare.iter().chain(std::iter::repeat(&false)))
            .map(|(row, bare)| Row {
                title: !bare,
                ..row
            })
            .collect()
    }

    /// The rows Kitsu serves on page `place`, from 1.
    fn page(&self, place: u32) -> Vec<Row> {
        let rows = self.rows();
        let from = (at(place) - 1) * PAGE;
        rows.into_iter().skip(from).take(PAGE).collect()
    }

    /// The last page holding a row, and 1 for a list of none.
    fn last_page(&self) -> u32 {
        let rows = at(self.numbered) + self.trailing;
        u32::try_from(rows.div_ceil(PAGE).max(1)).expect("a few pages")
    }

    /// The pages of the list at hand: `held` says how each is, from
    /// page 1 to the page after the last.
    fn at_hand(&self, held: &[Held]) -> BTreeMap<u32, Page> {
        (1..=self.last_page() + 1)
            .zip(held)
            .filter_map(|(place, held)| match held {
                Held::No => None,
                Held::Kept => Some((place, kept(&self.page(place)))),
                Held::Fetched => Some((place, fetched(&self.page(place)))),
            })
            .collect()
    }
}

fn list() -> impl Strategy<Value = List> {
    (
        0u32..18,
        0usize..12,
        proptest::collection::vec(prop_oneof![5 => Just(false), 1 => Just(true)], 30),
    )
        .prop_map(|(numbered, trailing, bare)| List {
            numbered,
            trailing,
            bare,
        })
}

/// A list with every row kept, whose last numbered episode sits
/// before the list's last page, which is short and holds only rows
/// with no number.
fn list_ending_past_its_last_episode() -> impl Strategy<Value = List> {
    (1u32..13, 1usize..3 * PAGE)
        .prop_filter("the last page is short", |(numbered, trailing)| {
            !(at(*numbered) + trailing).is_multiple_of(PAGE)
        })
        .prop_filter("the last episode is before it", |(numbered, trailing)| {
            (at(*numbered) + trailing).div_ceil(PAGE) > at(page_of(*numbered))
        })
        .prop_map(|(numbered, trailing)| List {
            numbered,
            trailing,
            bare: Vec::new(),
        })
}

/// A list whose last page is short, holds the last numbered episode
/// and has every row kept. Rows before that page may be dropped.
fn list_ending_on_its_last_episode() -> impl Strategy<Value = List> {
    (
        1u32..18,
        0usize..PAGE,
        proptest::collection::vec(prop_oneof![3 => Just(false), 1 => Just(true)], 30),
    )
        .prop_filter("the last page is short", |(numbered, trailing, _)| {
            !(at(*numbered) + trailing).is_multiple_of(PAGE)
        })
        .prop_filter("the last episode is on it", |(numbered, trailing, _)| {
            (at(*numbered) + trailing).div_ceil(PAGE) == at(page_of(*numbered))
        })
        .prop_map(|(numbered, trailing, mut bare)| {
            bare.truncate((at(page_of(numbered)) - 1) * PAGE);
            List {
                numbered,
                trailing,
                bare,
            }
        })
}

/// A list, and the same list later: episodes added after its last,
/// rows with no number added at its end. Each has rows of its own
/// that the parser drops.
fn list_then_and_now() -> impl Strategy<Value = (List, List)> {
    let bare = || proptest::collection::vec(prop_oneof![5 => Just(false), 1 => Just(true)], 30);
    (0u32..12, 0usize..7, 0u32..7, 0usize..4, bare(), bare()).prop_map(
        |(numbered, trailing, more, tail, bare_then, bare_now)| {
            let then = List {
                numbered,
                trailing,
                bare: bare_then,
            };
            let now = List {
                numbered: numbered + more,
                trailing: trailing + tail,
                bare: bare_now,
            };
            (then, now)
        },
    )
}

proptest! {
    /// Every episode read is one a page holds under a number from 1,
    /// they come in the order of their numbers, each once, and none
    /// carries a length of zero.
    #[test]
    fn what_is_read_is_what_the_pages_hold(pages in any_pages()) {
        let listed = listed(&pages, PAGE);
        let numbers: Vec<u32> = listed.episodes.iter().map(|e| e.number).collect();
        prop_assert!(numbers.windows(2).all(|w| w[0] < w[1]));
        let held: std::collections::BTreeSet<u32> = pages
            .values()
            .flat_map(|page| &page.kept)
            .filter_map(|e| e.number)
            .filter(|n| *n >= 1)
            .collect();
        prop_assert_eq!(numbers, held.into_iter().collect::<Vec<_>>());
        for episode in &listed.episodes {
            let records = pages
                .values()
                .flat_map(|page| &page.kept)
                .filter(|e| e.number == Some(episode.number));
            let lengths: Vec<Option<u32>> =
                records.clone().map(|e| e.length.filter(|n| *n > 0)).collect();
            prop_assert!(lengths.contains(&episode.length_minutes.map(std::num::NonZeroU32::get)));
            let days: Vec<Option<i64>> = records
                .map(|e| crate::account::episode_map_rules::days(e.airdate.as_deref()))
                .collect();
            prop_assert!(days.contains(&episode.aired_on));
        }
    }

    /// Whatever the pages, an end said is the highest episode at
    /// hand, so no episode at hand is past it.
    #[test]
    fn an_end_is_the_highest_episode_at_hand(pages in any_pages()) {
        let listed = listed(&pages, PAGE);
        if let Some(end) = listed.end {
            prop_assert_eq!(Some(end), listed.episodes.iter().map(|e| e.number).max());
        }
    }

    /// With no count of rows served on any page, no end is said.
    #[test]
    fn with_no_count_at_hand_no_end_is_said(pages in any_pages()) {
        let uncounted: BTreeMap<u32, Page> = pages
            .into_iter()
            .map(|(place, page)| (place, Page { served: None, ..page }))
            .collect();
        prop_assert_eq!(listed(&uncounted, PAGE).end, None);
    }

    /// Pages cut from one list, each held one way or another. The
    /// end is said exactly when the list's last page shows it: that
    /// page was fetched, is short, has no row dropped and holds the
    /// last numbered episode, and the page after it is not held
    /// without a count. It is then the last numbered episode,
    /// however the pages before it are held and whatever rows were
    /// dropped on them. Otherwise nothing is said.
    #[test]
    fn the_end_said_is_the_end_of_the_list_the_pages_were_cut_from(
        list in list(),
        held in proptest::collection::vec(held(), 8),
    ) {
        let pages = list.at_hand(&held);
        let last = list.last_page();
        let whole = held[at(last) - 1] == Held::Fetched && list.page(last).iter().all(|r| r.title);
        let short = !list.rows().len().is_multiple_of(PAGE);
        let holds_the_last = list.numbered >= 1 && page_of(list.numbered) == last;
        let after = held[at(last)];
        let shown = short && whole && holds_the_last && after != Held::Kept;
        let said = listed(&pages, PAGE).end;
        prop_assert_eq!(said, shown.then_some(list.numbered), "{:?}", pages);
    }

    /// A list whose last page is short and holds its last numbered
    /// episode, that page fetched with every row kept: the end is
    /// said, however the pages before it are held and whatever rows
    /// were dropped on them. Then the last page is spoiled, each way
    /// it can be: not at hand, held with no count, or served with a
    /// row the parser dropped. No end is said then.
    #[test]
    fn the_last_page_alone_says_the_end_and_spoiling_it_takes_the_end_away(
        list in list_ending_on_its_last_episode(),
        before in proptest::collection::vec(held(), 8),
        after in prop_oneof![Just(Held::No), Just(Held::Fetched)],
        pick in any::<proptest::sample::Index>(),
        way in 0usize..3,
    ) {
        let last = list.last_page();
        prop_assert_eq!(page_of(list.numbered), last, "the last episode is on the last page");
        let mut held = before;
        held[at(last) - 1] = Held::Fetched;
        held[at(last)] = after;
        let pages = list.at_hand(&held);
        prop_assert_eq!(listed(&pages, PAGE).end, Some(list.numbered), "{:?}", pages);
        let rows = list.page(last);
        prop_assert!(!rows.is_empty() && rows.len() < PAGE, "the last page is short");
        let mut spoiled = pages.clone();
        match way {
            0 => {
                spoiled.remove(&last);
            }
            1 => {
                spoiled.insert(last, kept(&rows));
            }
            _ => {
                let mut dropped = rows.clone();
                let at = pick.index(dropped.len());
                dropped[at] = Row { title: false, airdate: None, ..dropped[at] };
                spoiled.insert(last, fetched(&dropped));
            }
        }
        // With the last page gone, an earlier page is the furthest.
        // It is full, or held as it was before, so it ends nothing
        // at the last numbered episode either.
        let said = listed(&spoiled, PAGE).end;
        prop_assert_eq!(said, None, "way {}: {:?}", way, spoiled);
    }

    /// A list whose last numbered episode sits before its last page,
    /// all of it fetched with every row kept: no end is said. The
    /// last page holds no numbered episode, and the page that holds
    /// the last one is not the page the list is seen to end on.
    #[test]
    fn an_episode_before_the_last_page_is_not_said_to_be_the_end(
        list in list_ending_past_its_last_episode(),
    ) {
        let last = list.last_page();
        prop_assert!(page_of(list.numbered) < last, "the last episode is before the last page");
        let all = vec![Held::Fetched; at(last) + 1];
        let pages = list.at_hand(&all);
        prop_assert_eq!(listed(&pages, PAGE).end, None, "{:?}", pages);
    }

    /// With only full pages at hand, however many and however held,
    /// the end is not known.
    #[test]
    fn full_pages_never_end_the_list(count in 0u32..5, counted in any::<bool>()) {
        let pages: BTreeMap<u32, Page> = (1..=count)
            .map(|place| {
                let first = (place - 1) * 5 + 1;
                let rows: Vec<Row> = (first..first + 5).map(Row::titled).collect();
                (place, if counted { fetched(&rows) } else { kept(&rows) })
            })
            .collect();
        prop_assert_eq!(listed(&pages, PAGE).end, None);
    }

    /// The page holding an episode holds it and no earlier page does.
    #[test]
    fn an_episode_is_on_the_page_that_holds_it(episode in 1u32.., size in 1u32..200) {
        let place = page_holding(episode, size).expect("a numbered episode has a page");
        let last_on_page = u64::from(place) * u64::from(size);
        let first_on_page = last_on_page - u64::from(size) + 1;
        prop_assert!(first_on_page <= u64::from(episode) && u64::from(episode) <= last_on_page);
    }
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(4096))]

    /// Pages read at two times: a list, and the same list after it
    /// grew, each page at hand cut from one or the other, with rows
    /// the parser dropped on any of them. An end said is the last
    /// numbered episode of the list the furthest page served rows
    /// was cut from, kept of them or not, and that page was fetched.
    /// So it was the end of Kitsu's list when that page was read,
    /// and not an episode some older page happened to stop at.
    ///
    /// An end is said for few of the inputs, so this one runs many
    /// more than the rest.
    #[test]
    fn an_end_said_was_the_end_of_the_list_when_its_last_page_was_read(
        (then, now) in list_then_and_now(),
        held in proptest::collection::vec((held(), any::<bool>()), 8),
    ) {
        let mut pages = BTreeMap::new();
        let mut furthest = None;
        for (place, (held, late)) in (1..=now.last_page() + 1).zip(&held) {
            let list = if *late { &now } else { &then };
            let rows = list.page(place);
            let page = match held {
                Held::No => continue,
                Held::Kept => kept(&rows),
                Held::Fetched => fetched(&rows),
            };
            pages.insert(place, page);
            if !rows.is_empty() {
                furthest = Some((*held, list.numbered));
            }
        }
        if let Some(end) = listed(&pages, PAGE).end {
            prop_assert_eq!(furthest, Some((Held::Fetched, end)), "{:?}", pages);
        }
    }
}

/// Kitsu's pages of a list numbered `first` on, `length` rows long,
/// `PAGE` to a page: the rows `bare` says (by place, from 0) have
/// neither a title nor a date, and only the pages `read` are at hand,
/// each as `held` says.
fn numbered_from(
    first: u32,
    length: u32,
    bare: &[bool],
    read: &BTreeMap<u32, bool>,
) -> BTreeMap<u32, Page> {
    let rows: Vec<Row> = (first..first + length)
        .zip(bare.iter().chain(std::iter::repeat(&false)))
        .map(|(number, bare)| Row {
            title: !bare,
            ..Row::titled(number)
        })
        .collect();
    read.iter()
        .filter_map(|(&place, &counted)| {
            let from = (at(place) - 1) * PAGE;
            let page: Vec<Row> = rows.iter().skip(from).take(PAGE).copied().collect();
            (!page.is_empty()).then(|| (place, if counted { fetched(&page) } else { kept(&page) }))
        })
        .collect()
}

/// A list's length, which of its rows are bare, and which of its first
/// six pages are at hand, each fetched or kept.
fn numbered_shape() -> impl Strategy<Value = (u32, Vec<bool>, BTreeMap<u32, bool>)> {
    (
        1u32..30,
        proptest::collection::vec(prop_oneof![4 => Just(false), 1 => Just(true)], 30),
        proptest::collection::btree_map(1u32..7, any::<bool>(), 1..5),
    )
}

proptest! {
    /// A list from 1 whose count runs past its numbers is read by
    /// number, whichever of its pages are at hand.
    #[test]
    fn a_list_from_one_is_read_by_number(
        (length, bare, read) in numbered_shape(),
        more in 1u32..20,
    ) {
        let pages = numbered_from(1, length, &bare, &read);
        let count = Some(length + more);
        prop_assert!(!numbered_on(&pages, PAGE, count));
        prop_assert_eq!(listed_by_number(&pages, PAGE, count), listed(&pages, PAGE));
    }

    /// A list numbered on from an earlier season, starting on its count
    /// or past it, has no episode read by number, whichever of its
    /// pages are at hand, and no end said.
    #[test]
    fn a_list_numbered_on_has_no_episode_read_by_number(
        (length, bare, read) in numbered_shape(),
        past in 0u32..20,
    ) {
        let first = (length + past).max(2);
        let pages = numbered_from(first, length, &bare, &read);
        let by_number = listed_by_number(&pages, PAGE, Some(length));
        prop_assert!(by_number.episodes.is_empty(), "{:?}", by_number.episodes);
        prop_assert_eq!(by_number.end, None);
    }

    /// With no count there is no list numbered on: the pages are read
    /// as they are.
    #[test]
    fn with_no_count_every_list_is_read_by_number(pages in any_pages()) {
        prop_assert!(!numbered_on(&pages, PAGE, None));
        prop_assert_eq!(listed_by_number(&pages, PAGE, None), listed(&pages, PAGE));
    }
}
