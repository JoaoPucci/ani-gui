//! Properties of how a media playlist is cut.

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
    fn ranges_with_no_offset_follow_one_another(
        lens in proptest::collection::vec(1u64..1_000_000, 1..30),
        first in 0u64..1_000_000,
    ) {
        let mut text = String::from("#EXTM3U\n#EXT-X-TARGETDURATION:10\n");
        for (i, len) in lens.iter().enumerate() {
            let range = if i == 0 { format!("{len}@{first}") } else { len.to_string() };
            text.push_str(&format!("#EXTINF:10.0,\n#EXT-X-BYTERANGE:{range}\nall.ts\n"));
        }
        let listed = segments(&text, "https://cdn.invalid/i.m3u8").expect("segments");
        prop_assert_eq!(listed.len(), lens.len());
        let mut start = first;
        for (segment, len) in listed.iter().zip(&lens) {
            prop_assert_eq!(segment.range, Some(ByteRange { start, len: *len }));
            start += len;
        }
    }

    #[test]
    fn the_last_length_before_an_address_is_the_segments(
        millis in proptest::collection::vec(1u32..12_000, 1..6),
    ) {
        let mut text = String::from("#EXTM3U\n");
        for ms in &millis {
            text.push_str(&format!("#EXTINF:{}.{:03},\n", ms / 1000, ms % 1000));
        }
        text.push_str("a.ts\n");
        let listed = segments(&text, "https://cdn.invalid/i.m3u8").expect("segments");
        let last = millis.last().copied().expect("one");
        prop_assert_eq!(listed.len(), 1);
        prop_assert!((listed[0].secs - f64::from(last) / 1000.0).abs() < 1e-9);
    }
}
