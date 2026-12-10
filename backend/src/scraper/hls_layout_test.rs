//! The pieces two files' playlists are compared by, against the
//! masters a host served for the copied sub the fake-dub study found
//! and against playlists in the shapes its records describe.

use super::*;

const COPIED_SUB_DUB: &str = include_str!("../../../tests/fixtures/hls/dub/copied_sub_dub.m3u8");
const ONE_TRACK_DUB: &str = include_str!("../../../tests/fixtures/hls/dub/one_track_dub.m3u8");
const THREE_TRACKS: &str = include_str!("../../../tests/fixtures/hls/dub/three_tracks.m3u8");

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

/// Transport-stream packets: `count` of them, each the sync byte and
/// 187 bytes of `fill`.
fn packets(count: usize, fill: u8) -> Vec<u8> {
    let mut bytes = Vec::new();
    for _ in 0..count {
        bytes.push(0x47);
        bytes.extend(std::iter::repeat_n(fill, 187));
    }
    bytes
}

#[test]
fn a_segment_is_read_from_where_its_stream_begins() {
    let stream = packets(6, 0x11);
    let mut disguised = b"\x89PNG\r\n\x1a\n".to_vec();
    disguised.extend_from_slice(&stream);
    assert_eq!(from_sync(&disguised), &stream[..]);
    assert_eq!(from_sync(&stream), &stream[..]);
}

#[test]
fn a_sync_byte_the_packets_after_it_do_not_follow_is_passed_over() {
    let stream = packets(6, 0x22);
    let mut fronted = b"GIF89a".to_vec();
    fronted.extend_from_slice(&stream);
    assert_eq!(from_sync(&fronted), &stream[..], "G of GIF is 0x47");
}

#[test]
fn a_segment_with_no_stream_in_it_is_itself() {
    let bytes = b"ftypisom no sync here".to_vec();
    assert_eq!(from_sync(&bytes), &bytes[..]);
    assert_eq!(from_sync(&[]), &[] as &[u8]);
}

#[test]
fn a_segment_that_is_no_stream_stays_whole_whatever_it_ends_with() {
    // An fMP4 or encrypted segment may hold 0x47 anywhere, its last
    // byte included: no run of packets starts there, so it is compared
    // whole, never by a tail.
    let mut bytes = b"ftypisom".to_vec();
    bytes.extend(std::iter::repeat_n(0x00, 4000));
    bytes.push(0x47);
    assert_eq!(from_sync(&bytes), &bytes[..]);
    let mut strided = b"moof".to_vec();
    strided.extend(std::iter::repeat_n(0x11, 900));
    for at in [300, 488] {
        strided[at] = 0x47;
    }
    assert_eq!(
        from_sync(&strided),
        &strided[..],
        "two aligned 0x47s are no stream"
    );
}

#[test]
fn a_stream_with_bytes_after_its_last_packet_is_read_from_its_start() {
    let stream = packets(6, 0x22);
    let mut disguised = b"\x89PNG".to_vec();
    disguised.extend_from_slice(&stream);
    disguised.extend_from_slice(b"trailer");
    let found = from_sync(&disguised);
    assert_eq!(found.len(), stream.len() + b"trailer".len());
    assert!(found.starts_with(&stream));
}

#[test]
fn the_stream_is_looked_for_only_near_the_front() {
    // A stream starting past the first 64 KiB is not looked for: the
    // segment is compared whole, and the search stays short.
    let mut bytes = vec![0x00; 70 * 1024];
    bytes.extend_from_slice(&packets(6, 0x22));
    assert_eq!(from_sync(&bytes), &bytes[..]);
}

#[test]
fn a_lone_sync_byte_near_the_end_of_a_short_segment_is_no_start() {
    // Past the segment's first byte, a start needs a full run of
    // packets: one 0x47 with a packet's worth of bytes after it is
    // not a stream.
    for len in [1_000, 20_000, 60_000] {
        let mut bytes = vec![0x11; len];
        bytes[len - 200] = 0x47;
        assert_eq!(from_sync(&bytes), &bytes[..], "{len}");
    }
    // A stream of fewer packets than a run is still read from the
    // segment's first byte.
    let short = packets(2, 0x22);
    assert_eq!(from_sync(&short), &short[..]);
}
