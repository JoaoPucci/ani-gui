//! Where a segment's stream begins, against segments in the shapes the
//! fake-dub study's records describe: a stream alone, behind an image
//! header, and bytes that are no stream.

use super::*;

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

#[test]
fn where_a_stream_begins_is_said_and_none_where_there_is_none() {
    assert_eq!(
        stream_start(&packets(1, 0)),
        Some(0),
        "one packet at the first byte"
    );
    assert_eq!(stream_start(&packets(6, 0)), Some(0));
    let behind = [b"\x89PNG\r\n\x1a\n".as_slice(), &packets(6, 0)].concat();
    assert_eq!(stream_start(&behind), Some(8));
    let placeholder = [b"\x89PNG\r\n".as_slice(), &[0x11; 4000]].concat();
    assert_eq!(stream_start(&placeholder), None);
    assert_eq!(stream_start(&[]), None);
}
