//! How a range is asked for and its answer read, apart from any host.

use super::*;

const ASKED: ByteRange = ByteRange {
    start: 1000,
    len: 1000,
};

#[test]
fn a_range_is_asked_for_by_its_first_and_last_byte() {
    assert_eq!(asked(ASKED).as_deref(), Some("bytes=1000-1999"));
    assert_eq!(
        asked(ByteRange { start: 0, len: 1 }).as_deref(),
        Some("bytes=0-0")
    );
    assert_eq!(asked(ByteRange { start: 7, len: 0 }), None, "no last byte");
    assert_eq!(
        asked(ByteRange {
            start: u64::MAX,
            len: 2
        }),
        None,
        "past the last byte an offset names"
    );
}

#[test]
fn where_a_content_range_says_its_bytes_start() {
    assert_eq!(said_start("bytes 1000-1999/4096"), Some(1000));
    assert_eq!(said_start("bytes 1000-1999/*"), Some(1000));
    assert_eq!(said_start("  bytes 1000-1999/4096 "), Some(1000));
    for unsaid in [
        "bytes */4096",
        "1000-1999/4096",
        "items 1000-1999/4096",
        "bytes x-1999/4096",
        "",
    ] {
        assert_eq!(said_start(unsaid), None, "{unsaid:?}");
    }
}

#[test]
fn an_answer_is_the_range_asked_or_a_failure() {
    let whole: Vec<u8> = (0..=255u8).cycle().take(4096).collect();
    let range = whole[1000..2000].to_vec();
    assert_eq!(
        answered(whole.clone(), Answer::Whole, ASKED).expect("taken from the whole"),
        range
    );
    assert!(answered(whole[..1500].to_vec(), Answer::Whole, ASKED).is_err());
    for said in [None, Some(1000)] {
        assert_eq!(
            answered(range.clone(), Answer::Range(said), ASKED).expect("as asked"),
            range
        );
    }
    assert!(answered(range.clone(), Answer::Range(Some(0)), ASKED).is_err());
    assert!(answered(range[..999].to_vec(), Answer::Range(None), ASKED).is_err());
}
