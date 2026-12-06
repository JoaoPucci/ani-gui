//! Property coverage for Kitsu's facts of a show's episodes.

use std::collections::BTreeMap;

use super::tests::kitsu;
use super::*;
use proptest::prelude::*;

const PAGE: usize = 5;

/// One record: a number or none, a length or none (zero among them),
/// a date or none (some of them not dates).
fn record() -> impl Strategy<Value = KitsuEpisode> {
    (
        proptest::option::of(0u32..40),
        proptest::option::of(0u32..60),
        proptest::option::of(prop_oneof![
            Just("2026-12-07"),
            Just("2026-01-01"),
            Just("2026-02-30"),
            Just("2026"),
            Just("")
        ]),
    )
        .prop_map(|(number, length, airdate)| kitsu(number, length, airdate))
}

/// Pages at hand: any of the first six, each holding up to a page of
/// records.
fn pages() -> impl Strategy<Value = BTreeMap<u32, Vec<KitsuEpisode>>> {
    proptest::collection::btree_map(1u32..7, proptest::collection::vec(record(), 0..=PAGE), 0..5)
}

proptest! {
    /// Every episode read is one a page holds under a number from 1,
    /// they come in the order of their numbers, each once, and none
    /// carries a length of zero.
    #[test]
    fn what_is_read_is_what_the_pages_hold(pages in pages()) {
        let listed = listed(&pages, PAGE);
        let numbers: Vec<u32> = listed.episodes.iter().map(|e| e.number).collect();
        prop_assert!(numbers.windows(2).all(|w| w[0] < w[1]));
        let held: std::collections::BTreeSet<u32> = pages
            .values()
            .flatten()
            .filter_map(|e| e.number)
            .filter(|n| *n >= 1)
            .collect();
        prop_assert_eq!(numbers, held.into_iter().collect::<Vec<_>>());
        for episode in &listed.episodes {
            let records = pages.values().flatten().filter(|e| e.number == Some(episode.number));
            let lengths: Vec<Option<u32>> = records.clone().map(|e| e.length.filter(|n| *n > 0)).collect();
            prop_assert!(lengths.contains(&episode.length_minutes.map(std::num::NonZeroU32::get)));
            let days: Vec<Option<i64>> = records
                .map(|e| crate::account::episode_map_rules::days(e.airdate.as_deref()))
                .collect();
            prop_assert!(days.contains(&episode.aired_on));
        }
    }

    /// The list's end is given only on the evidence of a page that
    /// ends it, and is then an episode read from that evidence.
    #[test]
    fn the_end_is_only_ever_read_from_a_page_that_ends_the_list(pages in pages()) {
        let listed = listed(&pages, PAGE);
        let ends_it = pages.iter().any(|(place, records)| {
            let short = !records.is_empty() && records.len() < PAGE;
            let empty_after_full = records.is_empty()
                && place
                    .checked_sub(1)
                    .and_then(|before| pages.get(&before))
                    .is_some_and(|before| before.len() == PAGE);
            short || empty_after_full
        });
        if let Some(end) = listed.end {
            prop_assert!(ends_it);
            prop_assert!(listed.episodes.iter().any(|e| e.number == end));
        }
        if !ends_it {
            prop_assert_eq!(listed.end, None);
        }
    }

    /// With only full pages at hand, however many, the end is not
    /// known.
    #[test]
    fn full_pages_never_end_the_list(count in 0u32..5) {
        let pages: BTreeMap<u32, Vec<KitsuEpisode>> = (1..=count)
            .map(|place| {
                let first = (place - 1) * 5 + 1;
                (place, (first..first + 5).map(|n| kitsu(Some(n), Some(24), None)).collect())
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
