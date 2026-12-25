//! Property coverage for a media playlist's length.

use proptest::prelude::*;

use super::*;

fn playlist(lengths: &[u32]) -> String {
    let mut body = String::from("#EXTM3U\n#EXT-X-TARGETDURATION:10\n");
    for (i, millis) in lengths.iter().enumerate() {
        body.push_str(&format!(
            "#EXTINF:{}.{:03},\nseg-{i}.ts\n",
            millis / 1000,
            millis % 1000
        ));
    }
    body.push_str("#EXT-X-ENDLIST\n");
    body
}

proptest! {
    /// The length is the sum of what the segments say, whatever their
    /// number and order.
    #[test]
    fn the_length_is_the_sum(lengths in proptest::collection::vec(1u32..12_000, 1..400)) {
        let total: f64 = lengths.iter().map(|m| f64::from(*m) / 1000.0).sum();
        let read = media_duration(&playlist(&lengths)).expect("a media playlist");
        prop_assert!((read - total).abs() < 1e-6, "{} against {}", read, total);
    }

    /// One more segment makes the playlist longer by its length.
    #[test]
    fn a_segment_more_is_its_length_more(
        lengths in proptest::collection::vec(1u32..12_000, 1..100),
        more in 1u32..12_000,
    ) {
        let before = media_duration(&playlist(&lengths)).expect("a media playlist");
        let mut longer = lengths.clone();
        longer.push(more);
        let after = media_duration(&playlist(&longer)).expect("a media playlist");
        prop_assert!((after - before - f64::from(more) / 1000.0).abs() < 1e-6);
    }

    /// Text that does not open as a playlist has no length.
    #[test]
    fn what_is_not_a_playlist_has_none(text in "[^#]{0,40}") {
        prop_assert_eq!(media_duration(&text), None);
    }
}
