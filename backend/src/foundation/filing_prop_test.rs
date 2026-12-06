//! Property coverage for a show's place on a shared entry.

use super::*;
use crate::account::episode_map::{Evidence, Identity, KitsuShow, Segment, Shape, TrackerShow};
use crate::account::episode_map_rules::map_show;
use proptest::prelude::*;

/// A part: its Kitsu id, its count, and the day of 2020 it started.
fn part(index: usize, count: u32, day: u32) -> KitsuShow {
    KitsuShow {
        id: format!("k{index}"),
        episodes: Some(count),
        start: Some(format!("2020-{:02}-{:02}", day / 28 + 1, day % 28 + 1)),
        end: None,
    }
}

proptest! {
    /// Parts filed on one entry that sum to its total are each placed
    /// after the parts that started before them, whatever order Kitsu
    /// lists them in, and between them cover the entry exactly.
    #[test]
    fn each_part_of_a_shared_entry_is_placed_after_the_parts_before_it(
        counts in proptest::collection::vec(1u32..30, 2..5),
        days in proptest::sample::subsequence((0u32..300).collect::<Vec<_>>(), 4),
        listed_from in 0usize..4,
        mal in 1u32..,
    ) {
        // The parts in airing order, then listed from another start.
        let parts: Vec<KitsuShow> = counts
            .iter()
            .enumerate()
            .map(|(i, count)| part(i, *count, days[i]))
            .collect();
        let total: u32 = counts.iter().sum();
        let mut lead = 0;
        for (i, ours) in parts.iter().enumerate() {
            let mut sharing = parts.clone();
            sharing.rotate_left(listed_from % parts.len());
            let map = map_show(&Evidence {
                kitsu: ours.clone(),
                entry: TrackerShow { id: mal, episodes: Some(total), ..TrackerShow::default() },
                sharing,
                ..Evidence::default()
            });
            prop_assert_eq!(place_on(&map, mal), Some((lead, counts[i])));
            lead += counts[i];
        }
        prop_assert_eq!(lead, total);
    }

    /// Parts that do not sum to the entry's total place nothing.
    #[test]
    fn parts_that_do_not_sum_to_the_total_place_nothing(
        counts in proptest::collection::vec(1u32..30, 2..5),
        days in proptest::sample::subsequence((0u32..300).collect::<Vec<_>>(), 4),
        off in 1u32..10,
        mal in 1u32..,
    ) {
        let parts: Vec<KitsuShow> = counts
            .iter()
            .enumerate()
            .map(|(i, count)| part(i, *count, days[i]))
            .collect();
        let total: u32 = counts.iter().sum::<u32>() + off;
        let map = map_show(&Evidence {
            kitsu: parts[0].clone(),
            entry: TrackerShow { id: mal, episodes: Some(total), ..TrackerShow::default() },
            sharing: parts,
            ..Evidence::default()
        });
        prop_assert_eq!(place_on(&map, mal), None);
    }

    /// Only the shared-entry rule's map, filing the whole show on the
    /// entry asked about, gives a place. Any other map gives none.
    #[test]
    fn only_a_whole_shared_entry_map_on_this_entry_gives_a_place(
        shape in prop_oneof![
            Just(Shape::SharedEntry),
            Just(Shape::Chain),
            Just(Shape::Extras),
            Just(Shape::Identity(Identity::CountsAgree)),
        ],
        segments in proptest::collection::vec(
            (1u32..5, 1u32..3, 1u32..20, 0u32..20, proptest::collection::vec(1u32..20, 0..2)),
            0..3,
        ),
        mal in 1u32..5,
    ) {
        let segments: Vec<Segment> = segments
            .into_iter()
            .map(|(entry, kitsu_from, kitsu_to, lead, extras_after)| Segment {
                entry,
                entry_total: lead + kitsu_to,
                entry_finished: true,
                kitsu_from,
                kitsu_to,
                lead,
                extras_after,
            })
            .collect();
        let map = EpisodeMap { shape, segments };
        let whole = match map.segments.as_slice() {
            [s] => {
                shape == Shape::SharedEntry
                    && s.entry == mal
                    && s.kitsu_from == 1
                    && s.extras_after.is_empty()
            }
            _ => false,
        };
        let expected = whole.then(|| (map.segments[0].lead, map.segments[0].kitsu_to));
        prop_assert_eq!(place_on(&map, mal), expected);
    }
}
