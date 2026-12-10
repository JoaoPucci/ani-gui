//! Where two masters meet, against the masters a host served for the
//! copied sub the fake-dub study found and others its records hold.

use super::*;

const COPIED_SUB_DUB: &str = include_str!("../../../tests/fixtures/hls/dub/copied_sub_dub.m3u8");
const ONE_TRACK_DUB: &str = include_str!("../../../tests/fixtures/hls/dub/one_track_dub.m3u8");
const THREE_TRACKS: &str = include_str!("../../../tests/fixtures/hls/dub/three_tracks.m3u8");

#[test]
fn two_masters_meet_at_the_lowest_height_both_offer() {
    let a_from = "https://cdn.invalid/p/sub/master.m3u8?v=1";
    let b_from = "https://cdn.invalid/p/dub/master.m3u8?v=2";
    assert_eq!(
        lowest_common(COPIED_SUB_DUB, a_from, COPIED_SUB_DUB, b_from),
        Some((
            "https://cdn.invalid/p/sub/360/index.m3u8".into(),
            "https://cdn.invalid/p/dub/360/index.m3u8".into()
        ))
    );
    let only_1080 = "#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1,RESOLUTION=1920x1080\nhi.m3u8\n";
    assert_eq!(
        lowest_common(COPIED_SUB_DUB, a_from, only_1080, b_from),
        Some((
            "https://cdn.invalid/p/sub/1080/index.m3u8".into(),
            "https://cdn.invalid/p/dub/hi.m3u8".into()
        )),
        "the lowest height both have, not each one's lowest"
    );
}

#[test]
fn masters_sharing_no_height_meet_nowhere() {
    let only_480 = "#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1,RESOLUTION=854x480\nlo.m3u8\n";
    let from = "https://cdn.invalid/m.m3u8";
    assert_eq!(lowest_common(ONE_TRACK_DUB, from, only_480, from), None);
    assert_eq!(
        lowest_common(ONE_TRACK_DUB, from, ONE_TRACK_DUB, from),
        Some((
            "https://cdn.invalid/index-f1-v1-a1.m3u8".into(),
            "https://cdn.invalid/index-f1-v1-a1.m3u8".into()
        )),
        "an I-frame stanza is no rendition"
    );
    assert_eq!(
        lowest_common(THREE_TRACKS, "nowhere", THREE_TRACKS, from),
        None,
        "an address that does not join"
    );
}
