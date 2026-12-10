//! Properties of the pieces two files' playlists are compared by.

use super::*;
use proptest::prelude::*;

/// Segment lengths as a host writes them: a few decimal places.
fn lengths() -> impl Strategy<Value = Vec<u32>> {
    proptest::collection::vec(1u32..12_000, 1..40)
}

fn media(millis: &[u32]) -> String {
    let mut text = String::from("#EXTM3U\n#EXT-X-TARGETDURATION:12\n");
    for (i, ms) in millis.iter().enumerate() {
        text.push_str(&format!(
            "#EXTINF:{}.{:03},\ns{i}.ts\n",
            ms / 1000,
            ms % 1000
        ));
    }
    text.push_str("#EXT-X-ENDLIST\n");
    text
}

fn listed(millis: &[u32]) -> Vec<Segment> {
    segments(&media(millis), "https://cdn.invalid/i.m3u8").expect("segments")
}

proptest! {
    #[test]
    fn every_listed_segment_is_read_in_order(millis in lengths()) {
        let got = listed(&millis);
        prop_assert_eq!(got.len(), millis.len());
        for (i, (segment, ms)) in got.iter().zip(&millis).enumerate() {
            prop_assert!((segment.secs - f64::from(*ms) / 1000.0).abs() < 1e-9);
            prop_assert_eq!(&segment.url, &format!("https://cdn.invalid/s{i}.ts"));
        }
    }

    #[test]
    fn a_list_is_cut_like_itself_and_unlike_any_change_of_one_length(
        millis in lengths(), at in any::<prop::sample::Index>(), by in 1u32..500,
    ) {
        let a = listed(&millis);
        prop_assert!(same_layout(&a, &a));
        let mut changed = millis.clone();
        let i = at.index(changed.len());
        changed[i] += by;
        prop_assert!(!same_layout(&a, &listed(&changed)));
        prop_assert!(!same_layout(&a, &a[..a.len() - 1]));
    }

    #[test]
    fn the_segment_at_a_fraction_covers_that_moment(
        millis in lengths(), num in 0u32..=60, den in 1u32..=60,
    ) {
        let list = listed(&millis);
        let total: f64 = list.iter().map(|s| s.secs).sum();
        let found = at_fraction(&list, num, den);
        if num > den {
            prop_assert_eq!(found, None);
        } else {
            let i = found.expect("within the whole");
            let moment = total * f64::from(num) / f64::from(den);
            let start: f64 = list[..i].iter().map(|s| s.secs).sum();
            prop_assert!(start <= moment + 1e-6);
            prop_assert!(i + 1 == list.len() || moment < start + list[i].secs + 1e-6);
        }
    }

    #[test]
    fn a_stream_behind_any_front_is_found(
        front in proptest::collection::vec(any::<u8>(), 0..64),
        packets in 5usize..8, fill in any::<u8>(),
    ) {
        let mut stream = Vec::new();
        for _ in 0..packets {
            stream.push(0x47);
            stream.extend(std::iter::repeat_n(fill, 187));
        }
        let mut bytes = front.clone();
        bytes.extend_from_slice(&stream);
        let found = from_sync(&bytes);
        // Read from a place no later than the stream's start, and from
        // there to the end: never past the stream.
        prop_assert!(found.len() >= stream.len());
        prop_assert!(found.ends_with(&stream));
        prop_assert_eq!(found[0], 0x47);
    }

    #[test]
    fn what_is_compared_is_never_shorter_than_the_segment_past_its_front(
        bytes in proptest::collection::vec(any::<u8>(), 0..2000),
    ) {
        // Whatever the bytes, at most the first 64 KiB are passed over.
        let found = from_sync(&bytes);
        prop_assert!(bytes.ends_with(found));
        prop_assert!(found.len() + 64 * 1024 >= bytes.len());
        // Past the first byte, what is compared begins a full run of
        // packets.
        if found.len() != bytes.len() {
            prop_assert!(found.len() >= 5 * 188);
            for k in 0..5 {
                prop_assert_eq!(found[k * 188], 0x47);
            }
        }
    }

    #[test]
    fn masters_meet_at_a_height_each_offers_and_none_lower(
        a in proptest::collection::btree_set(1u32..9, 1..5),
        b in proptest::collection::btree_set(1u32..9, 1..5),
    ) {
        let master = |heights: &std::collections::BTreeSet<u32>| {
            let mut text = String::from("#EXTM3U\n");
            for h in heights.iter().rev() {
                text.push_str(&format!("#EXT-X-STREAM-INF:BANDWIDTH={h},RESOLUTION=1x{}\nh{h}.m3u8\n", h * 120));
            }
            text
        };
        let met = lowest_common(&master(&a), "https://a.invalid/m.m3u8", &master(&b), "https://b.invalid/m.m3u8");
        match a.intersection(&b).next() {
            None => prop_assert_eq!(met, None),
            Some(lowest) => prop_assert_eq!(met, Some((
                format!("https://a.invalid/h{lowest}.m3u8"),
                format!("https://b.invalid/h{lowest}.m3u8"),
            ))),
        }
    }
}
