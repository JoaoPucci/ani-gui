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

    /// What an end, when one is given, has to rest on. This says
    /// only that much: when an end has to be given is the business of
    /// the properties below and of the cases. It is the highest
    /// episode at hand, so no episode at hand is past it. The
    /// furthest page holding records is seen to be the list's last:
    /// it is not full, or the page after it is at hand and empty. And
    /// every page from the first holding that highest episode up to
    /// the furthest is at hand and full, so that none of them is
    /// where episodes past it could be.
    #[test]
    fn an_end_rests_on_the_last_page_and_on_no_page_missing_before_it(pages in pages()) {
        let listed = listed(&pages, PAGE);
        let Some(end) = listed.end else {
            return Ok(());
        };
        prop_assert_eq!(Some(end), listed.episodes.iter().map(|e| e.number).max());
        let furthest = pages.iter().rev().find(|(_, records)| !records.is_empty());
        let (place, records) = furthest.expect("an end needs a page with records");
        let after = place.checked_add(1).and_then(|after| pages.get(&after));
        prop_assert!(records.len() < PAGE || after.is_some_and(Vec::is_empty));
        let holder = pages
            .iter()
            .find(|(_, records)| records.iter().any(|r| r.number == Some(end)))
            .map(|(place, _)| *place)
            .expect("the end is an episode at hand");
        for between in holder..*place {
            let full = pages.get(&between).is_some_and(|records| records.len() == PAGE);
            prop_assert!(full, "page {} is missing or not full", between);
        }
    }

    /// A record that is no episode past the last one changes nothing
    /// of where the list ends: one with no number, one numbered zero,
    /// or one more record of an episode already at hand, put on the
    /// furthest page where that leaves the page not full.
    #[test]
    fn a_record_that_is_no_new_episode_leaves_the_end_where_it_was(
        pages in pages(),
        which in 0usize..3,
        pick in any::<proptest::sample::Index>(),
    ) {
        let before = listed(&pages, PAGE);
        let Some((place, records)) = pages.iter().rev().find(|(_, records)| !records.is_empty())
        else {
            return Ok(());
        };
        if records.len() + 1 >= PAGE {
            return Ok(());
        }
        let extra = match (which, before.episodes.as_slice()) {
            (0, _) | (_, []) => kitsu(None, Some(24), None),
            (1, _) => kitsu(Some(0), Some(24), None),
            (_, at_hand) => kitsu(Some(pick.get(at_hand).number), None, None),
        };
        let mut more = pages.clone();
        more.get_mut(place).expect("the furthest page").push(extra);
        prop_assert_eq!(listed(&more, PAGE).end, before.end);
    }

    /// Taking away a page that lies between the highest episode at
    /// hand and the furthest page never leaves an end standing: what
    /// that page held is no longer known.
    #[test]
    fn a_page_taken_from_the_middle_takes_the_end_with_it(pages in pages()) {
        let before = listed(&pages, PAGE);
        let Some(end) = before.end else {
            return Ok(());
        };
        let furthest = *pages
            .iter()
            .rev()
            .find(|(_, records)| !records.is_empty())
            .expect("an end needs a page with records")
            .0;
        let holder = *pages
            .iter()
            .find(|(_, records)| records.iter().any(|r| r.number == Some(end)))
            .expect("the end is an episode at hand")
            .0;
        for gone in holder.saturating_add(1)..furthest {
            let mut fewer = pages.clone();
            fewer.remove(&gone);
            prop_assert_eq!(listed(&fewer, PAGE).end, None, "without page {}", gone);
        }
    }

    /// A list read whole ends at its last episode: every page from
    /// the first to one that is not full, the episodes numbered from
    /// 1 in order. Records with no number after them change nothing.
    #[test]
    fn a_list_read_whole_ends_at_its_last_episode(
        count in 1u32..30,
        unnumbered in 0usize..3,
    ) {
        let mut records: Vec<KitsuEpisode> =
            (1..=count).map(|n| kitsu(Some(n), Some(24), None)).collect();
        records.extend(std::iter::repeat_with(|| kitsu(None, None, None)).take(unnumbered));
        let mut pages: BTreeMap<u32, Vec<KitsuEpisode>> = records
            .chunks(PAGE)
            .zip(1u32..)
            .map(|(chunk, place)| (place, chunk.to_vec()))
            .collect();
        if records.len().is_multiple_of(PAGE) {
            // A last page that is full is seen to be last by the
            // empty page after it.
            let after = u32::try_from(pages.len()).expect("a few pages") + 1;
            pages.insert(after, Vec::new());
        }
        prop_assert_eq!(listed(&pages, PAGE).end, Some(count));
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
