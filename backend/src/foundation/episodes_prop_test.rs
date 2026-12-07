//! Property coverage for Kitsu's facts of a show's episodes.
//!
//! Where the list ends is held against lists made here, not against
//! the rule's own conditions: a list of rows is written first, the
//! pages at hand are cut from it the way the app would hold them, and
//! what the rule says is compared with what the list is.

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

/// A list with every row kept, whose last numbered episode sits at
/// least one whole page before the list's last page, which is short.
fn list_with_pages_between() -> impl Strategy<Value = List> {
    (1u32..13, PAGE..3 * PAGE)
        .prop_filter("the last page is short", |(numbered, trailing)| {
            !(at(*numbered) + trailing).is_multiple_of(PAGE)
        })
        .prop_map(|(numbered, trailing)| List {
            numbered,
            trailing,
            bare: Vec::new(),
        })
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
    /// end is said exactly when the list shows it: the list's last
    /// page was fetched and is short, every page from the one
    /// holding the last numbered episode to it was fetched with no
    /// row dropped, and the page after the last is not held without
    /// a count. It is then the last numbered episode, whatever rows
    /// were dropped before its page. Otherwise nothing is said.
    #[test]
    fn the_end_said_is_the_end_of_the_list_the_pages_were_cut_from(
        list in list(),
        held in proptest::collection::vec(held(), 8),
    ) {
        let pages = list.at_hand(&held);
        let last = list.last_page();
        let rows = list.rows();
        let whole = |place: u32| {
            held[at(place) - 1] == Held::Fetched && list.page(place).iter().all(|r| r.title)
        };
        let short = !rows.len().is_multiple_of(PAGE);
        let after = held[at(last)];
        let tail_at_hand = list.numbered >= 1 && {
            (page_of(list.numbered)..=last).all(whole)
        };
        let shown = short && tail_at_hand && after != Held::Kept;
        let said = listed(&pages, PAGE).end;
        prop_assert_eq!(said, shown.then_some(list.numbered), "{:?}", pages);
    }

    /// A list whose last numbered episode sits pages before its last
    /// page, all of it fetched: the end is said. Then one of the
    /// pages from that episode's to the last is spoiled, each way a
    /// page can be: not at hand, held with no count, read when it
    /// was a row shorter, or served with a row the parser dropped.
    /// No end is said then. Every case has such a page to spoil.
    #[test]
    fn spoiling_a_page_between_the_last_episode_and_the_last_page_takes_the_end_away(
        list in list_with_pages_between(),
        pick in any::<proptest::sample::Index>(),
        way in 0usize..4,
    ) {
        let last = list.last_page();
        let all = vec![Held::Fetched; at(last) + 1];
        let pages = list.at_hand(&all);
        prop_assert_eq!(listed(&pages, PAGE).end, Some(list.numbered));
        let holder = page_of(list.numbered);
        prop_assert!(holder < last, "a page lies between");
        let between: Vec<u32> = (holder..last).collect();
        let place = *pick.get(&between);
        let mut spoiled = pages.clone();
        let rows = list.page(place);
        match way {
            0 => {
                spoiled.remove(&place);
            }
            1 => {
                spoiled.insert(place, kept(&rows));
            }
            2 => {
                spoiled.insert(place, fetched(&rows[..rows.len() - 1]));
            }
            _ => {
                let mut dropped = rows.clone();
                let at = dropped.len() - 1;
                dropped[at] = Row { title: false, airdate: None, ..dropped[at] };
                spoiled.insert(place, fetched(&dropped));
            }
        }
        // Where the spoiling took the last numbered episode off its
        // page, the one before it is on the same page, which is the
        // page spoiled.
        let said = listed(&spoiled, PAGE).end;
        prop_assert_eq!(said, None, "page {} spoiled way {}", place, way);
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
