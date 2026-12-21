//! What reads as a history with nothing in it: one that was never
//! written, whatever of its folder is there yet. One that is there and
//! out of reach is an error ([`crate::unreachable_cases`]).

use super::*;

use crate::unreachable_cases as cases;

#[test]
fn a_history_never_written_is_empty_with_its_folder_there_or_not() {
    let td = tempfile::tempdir().expect("tempdir");
    for path in [
        td.path().join("history"),
        td.path().join("state/ani-gui/history"),
    ] {
        assert_eq!(read_all(&path).expect("no history"), []);
    }
}

#[test]
fn a_history_out_of_reach_is_an_error_and_not_an_empty_one() {
    for case in cases::all("history") {
        let path = case.app.join("history");
        std::fs::write(&path, "3\tshow-1\tThe Show\n").expect("a row");
        if !case.out_of_reach() {
            continue;
        }
        assert!(read_all(&path).is_err(), "{}", case.name);
        assert!(
            upsert_and_write(&path, parse("1\tshow-2\tAnother\n").remove(0)).is_err(),
            "{}",
            case.name
        );
        assert!(case.still_linked(), "{}", case.name);
        case.back();
        assert_eq!(read_all(&path).expect("back").len(), 1, "{}", case.name);
    }
}

/// The app's folder may be a link that is in reach and holds no
/// history yet: that is a new history, not one out of reach.
#[test]
fn a_linked_folder_with_no_history_in_it_yet_is_an_empty_one() {
    for case in cases::all("another-file") {
        let path = case.app.join("history");
        assert_eq!(read_all(&path).expect("no history"), [], "{}", case.name);
        upsert_and_write(&path, parse("1\tshow-2\tAnother\n").remove(0)).expect("written");
        assert_eq!(read_all(&path).expect("read").len(), 1, "{}", case.name);
    }
}

/// A drive letter nothing is on: the drive the history was kept on has
/// gone, and with it every folder on the way up.
#[cfg(windows)]
#[test]
fn a_history_on_a_drive_that_has_gone_is_an_error() {
    let gone = ('D'..='Z')
        .map(|letter| std::path::PathBuf::from(format!("{letter}:\\")))
        .find(|root| std::fs::symlink_metadata(root).is_err())
        .expect("a letter with no drive");
    assert!(read_all(&gone.join("ani-gui").join("history")).is_err());
}

/// A history linked to a file kept elsewhere stays linked, and that file
/// is the one written.
#[test]
fn a_history_that_is_a_link_is_written_through_it() {
    for case in cases::linked("history", b"3\tshow-1\tThe Show\n") {
        let path = case.app.join("history");
        upsert_and_write(&path, parse("1\tshow-2\tAnother\n").remove(0)).expect("written");
        assert!(case.still_linked(), "{}", case.name);
        assert_eq!(
            read_all(&case.real).expect("the file").len(),
            2,
            "{}",
            case.name
        );
        assert!(
            !cases_sidecar(&case.app).exists(),
            "{}: nothing left beside the link",
            case.name
        );
    }
}

fn cases_sidecar(app: &std::path::Path) -> std::path::PathBuf {
    app.join("history.new")
}
