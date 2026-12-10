//! Properties of where a segment's stream begins.

use super::*;
use proptest::prelude::*;

proptest! {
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
    fn what_is_compared_starts_where_the_stream_is_said_to(
        bytes in proptest::collection::vec(any::<u8>(), 0..2000),
    ) {
        let said = stream_start(&bytes).map_or(&bytes[..], |at| &bytes[at..]);
        prop_assert_eq!(from_sync(&bytes), said);
    }
}
