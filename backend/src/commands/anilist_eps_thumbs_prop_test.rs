//! Property coverage for the stills a page of Kitsu's episodes takes
//! from AniList's listing, where the page is of a list Kitsu numbers on
//! from an earlier season.

use super::*;
use crate::meta::anilist_streaming_eps::StreamingEntry;
use proptest::prelude::*;

/// Kitsu's page `place`, twenty rows to a page, of a list numbered from
/// `first`, `rows` rows of it on the page, none with a still.
fn page(first: u32, place: u32, rows: u32) -> Vec<KitsuEpisode> {
    let from = first + 20 * (place - 1);
    (from..from + rows)
        .map(|n| KitsuEpisode {
            id: format!("e{n}"),
            canonical_title: None,
            season_number: None,
            number: Some(n),
            relative_number: Some(n - first + 1),
            length: None,
            synopsis: None,
            airdate: None,
            thumbnail: None,
        })
        .collect()
}

/// AniList's listing numbered `from` to `to`, each with a still,
/// counting `count`.
fn listing(from: u32, to: u32, count: Option<u32>, finished: bool) -> StreamingListing {
    StreamingListing {
        episodes: count,
        finished,
        entries: (from..=to)
            .map(|n| {
                let entry = StreamingEntry {
                    title: String::new(),
                    thumbnail: Some(format!("https://cr.cdn/{n}.jpg")),
                };
                (n, entry)
            })
            .collect(),
    }
}

proptest! {
    /// A page of a list from 1 takes its stills as it always did,
    /// whatever the listing and its count.
    #[test]
    fn a_page_of_a_list_from_1_takes_its_stills_by_number(
        place in 1u32..5,
        rows in 1u32..=20,
        (from, len) in (1u32..80, 0u32..40),
        count in proptest::option::of(1u32..120),
        finished in any::<bool>(),
    ) {
        let eps = page(1, place, rows);
        let anilist = listing(from, from + len, count, finished);
        prop_assert_eq!(merge_thumbs_on(eps.clone(), place, &anilist), merge_thumbs(eps, &anilist));
    }

    /// A page of a list numbered on from an earlier season takes no
    /// still from a listing numbered within its count, and takes them
    /// by number from one numbered past it.
    #[test]
    fn a_page_of_a_list_numbered_on_takes_no_still_from_a_listing_within_its_count(
        count in 1u32..40,
        past in 0u32..20,
        place in 1u32..3,
        rows in 1u32..=20,
        (from, len) in (1u32..60, 0u32..40),
        finished in any::<bool>(),
    ) {
        let first = (count + past).max(2);
        let eps = page(first, place, rows);
        let anilist = listing(from, from + len, Some(count), finished);
        let merged = merge_thumbs_on(eps.clone(), place, &anilist);
        if from + len <= count {
            prop_assert_eq!(merged, eps);
        } else {
            prop_assert_eq!(merged, merge_thumbs(eps, &anilist));
        }
    }
}
