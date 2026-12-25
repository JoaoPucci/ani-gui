//! The self-check's record when it is there and out of reach, or a
//! link to a record kept elsewhere ([`crate::unreachable_cases`]): an
//! install's record behind a link that leads nowhere is not a record
//! never written, and a write to a linked record keeps the file the
//! link names current.

use super::*;
use crate::sources::registry::ORDER;
use crate::unreachable_cases::{self as cases};

/// A record that counted seven plays of the first source.
fn kept() -> Vec<u8> {
    let mut record = Record::default();
    record.sources.insert(
        ORDER[0].label().to_string(),
        Watched {
            seen: 7,
            offset: Some(3),
            ..Watched::default()
        },
    );
    serde_json::to_vec(&record).expect("record")
}

#[test]
fn a_record_out_of_reach_reads_as_unreadable_and_is_never_written_over() {
    for case in cases::all(FILE_NAME) {
        let bytes = kept();
        std::fs::write(path_in(&case.app), &bytes).expect("the record");
        if !case.out_of_reach() {
            continue;
        }
        assert_eq!(shown(&case.app), None, "{}: shown as unreadable", case.name);
        assert_eq!(
            under_full_check(&case.app, ORDER[0]),
            Some(UNREADABLE_SINCE),
            "{}: no source trusted on it",
            case.name
        );
        assert_eq!(
            count_kept_drawing(&case.app, ORDER[0], || 0),
            Count::NotKept,
            "{}: nothing counted",
            case.name
        );
        record(&case.app, ORDER[0], Found::Clean);
        assert!(case.still_linked(), "{}: the link was replaced", case.name);
        case.back();
        assert_eq!(
            std::fs::read(path_in(&case.app)).expect("the record"),
            bytes,
            "{}: unchanged",
            case.name
        );
    }
}

#[test]
fn a_write_to_a_linked_record_goes_to_the_file_the_link_names() {
    for case in cases::linked(FILE_NAME, &kept()) {
        assert!(
            matches!(
                count_kept_drawing(&case.app, ORDER[0], || 0),
                Count::Kept(_)
            ),
            "{}: counted from the record it names",
            case.name
        );
        assert!(case.still_linked(), "{}: the link was replaced", case.name);
        let written: Record =
            serde_json::from_slice(&std::fs::read(&case.real).expect("the file")).expect("parses");
        assert_eq!(
            written.sources[ORDER[0].label()].seen,
            8,
            "{}: the file the link names holds the count",
            case.name
        );
    }
}

/// A linked record that does not parse is set aside beside the file the
/// link names, as every write through a link goes there: not beside the
/// link, in the app's folder, where the record it copies is not kept.
#[test]
fn a_linked_record_that_does_not_parse_is_set_aside_beside_the_file_the_link_names() {
    let bad_name = format!("{FILE_NAME}.bad");
    for case in cases::linked(FILE_NAME, b"not json") {
        assert!(
            matches!(
                count_kept_drawing(&case.app, ORDER[0], || 0),
                Count::Kept(_)
            ),
            "{}: counted on a new record",
            case.name
        );
        assert_eq!(
            std::fs::read(case.real.with_file_name(&bad_name)).ok(),
            Some(b"not json".to_vec()),
            "{}: the copy is beside the file the link names",
            case.name
        );
        assert!(
            !case.app.join(&bad_name).exists(),
            "{}: no copy beside the link",
            case.name
        );
        assert!(case.still_linked(), "{}: the link was replaced", case.name);
    }
}

/// The copy takes the name of the file the link ends at, with `.bad`
/// added: a record kept elsewhere under a name of its own is set aside
/// beside it under that name, not under the record's.
#[test]
fn a_linked_record_kept_under_another_name_is_set_aside_under_that_name() {
    let dir = tempfile::tempdir().expect("tempdir");
    let (app, synced) = (dir.path().join("app"), dir.path().join("synced"));
    std::fs::create_dir_all(&app).expect("the app's folder");
    std::fs::create_dir_all(&synced).expect("the synced folder");
    let real = synced.join("dub.json");
    std::fs::write(&real, b"not json").expect("the file");
    cases::link_file(&real, &path_in(&app));
    assert!(matches!(
        count_kept_drawing(&app, ORDER[0], || 0),
        Count::Kept(_)
    ));
    assert_eq!(
        std::fs::read(synced.join("dub.json.bad")).ok(),
        Some(b"not json".to_vec())
    );
    assert!(!synced.join(format!("{FILE_NAME}.bad")).exists());
    assert!(!app.join(format!("{FILE_NAME}.bad")).exists());
}
