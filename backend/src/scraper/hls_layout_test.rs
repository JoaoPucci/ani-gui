//! How a media playlist is cut, against playlists in the shapes the
//! fake-dub study's records describe and the master a host served for
//! the copied sub it found.

use super::*;

const COPIED_SUB_DUB: &str = include_str!("../../../tests/fixtures/hls/dub/copied_sub_dub.m3u8");

fn media(lengths: &[&str]) -> String {
    let mut text = String::from("#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:7\n");
    for (i, length) in lengths.iter().enumerate() {
        text.push_str(&format!("#EXTINF:{length},\nseg_{i:05}.ts.jpg\n"));
    }
    text.push_str("#EXT-X-ENDLIST\n");
    text
}

#[test]
fn a_media_playlist_lists_its_segments_joined_to_where_it_was_served() {
    let listed = segments(
        &media(&["6.757", "5.272"]),
        "https://cdn.invalid/p/a/360/index.m3u8",
    )
    .expect("segments");
    assert_eq!(
        listed,
        vec![
            Segment {
                secs: 6.757,
                url: "https://cdn.invalid/p/a/360/seg_00000.ts.jpg".into()
            },
            Segment {
                secs: 5.272,
                url: "https://cdn.invalid/p/a/360/seg_00001.ts.jpg".into()
            },
        ]
    );
}

#[test]
fn an_absolute_segment_address_is_kept() {
    let text = "#EXTM3U\n#EXTINF:4.0,\nhttps://other.invalid/s/seg-1.jpg\n#EXT-X-ENDLIST\n";
    let listed = segments(text, "https://cdn.invalid/index.m3u8").expect("segments");
    assert_eq!(listed[0].url, "https://other.invalid/s/seg-1.jpg");
}

#[test]
fn what_lists_no_segment_lists_none() {
    for (what, text) in [
        ("a master", COPIED_SUB_DUB),
        ("a page", "<html></html>"),
        ("an empty playlist", "#EXTM3U\n#EXT-X-ENDLIST\n"),
        (
            "a length that is no number",
            "#EXTM3U\n#EXTINF:abc,\nseg.ts\n",
        ),
    ] {
        assert_eq!(segments(text, "https://cdn.invalid/i.m3u8"), None, "{what}");
    }
    assert_eq!(
        segments(&media(&["6.0"]), "not a url"),
        None,
        "an address that does not join"
    );
}

#[test]
fn lists_cut_alike_have_the_same_layout() {
    let at = "https://cdn.invalid/a/i.m3u8";
    let sub = segments(&media(&["6.0", "6.0", "3.5"]), at).expect("sub");
    let dub = segments(
        &media(&["6.000", "6.0", "3.5"]),
        "https://cdn.invalid/b/i.m3u8",
    )
    .expect("dub");
    assert!(
        same_layout(&sub, &dub),
        "lengths, not addresses or spelling"
    );
    let longer = segments(&media(&["6.0", "6.0", "3.5", "1.0"]), at).expect("longer");
    assert!(!same_layout(&sub, &longer));
    let recut = segments(&media(&["6.0", "3.5", "6.0"]), at).expect("recut");
    assert!(!same_layout(&sub, &recut));
}

#[test]
fn the_segment_a_third_and_two_thirds_in_is_the_one_playing_there() {
    let listed = segments(&media(&["10"; 9]), "https://cdn.invalid/i.m3u8").expect("nine");
    assert_eq!(
        at_fraction(&listed, 1, 3),
        Some(3),
        "30 s is segment 3's start"
    );
    assert_eq!(at_fraction(&listed, 2, 3), Some(6));
    assert_eq!(at_fraction(&listed, 0, 3), Some(0));
    assert_eq!(
        at_fraction(&listed, 3, 3),
        Some(8),
        "the end is the last segment"
    );
    assert_eq!(at_fraction(&listed, 4, 3), None);
    assert_eq!(at_fraction(&listed, 1, 0), None);
    assert_eq!(at_fraction(&[], 1, 3), None);
}
