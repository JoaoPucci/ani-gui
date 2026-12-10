//! Properties of where two masters meet.

use super::*;
use proptest::prelude::*;

proptest! {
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
