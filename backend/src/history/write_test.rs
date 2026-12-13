//! The history file's write, in the situations every whole-file
//! writer is tested in ([`crate::whole_file_cases`]).

use super::*;

use crate::whole_file_cases as cases;

fn rows(ep: &str) -> Vec<HistoryEntry> {
    vec![HistoryEntry {
        ep_no: ep.into(),
        id: "the-show-77".into(),
        title: "The Show".into(),
        watched_at: None,
        kitsu_id: None,
        own_number: false,
    }]
}

#[test]
fn a_history_write_that_fails_leaves_no_new_file_behind() {
    let td = tempfile::tempdir().expect("tempdir");
    let path = td.path().join("history");
    cases::folder_at(&path);

    assert!(write_atomic(&path, &rows("1")).is_err());

    assert!(!cases::sidecar(&path, ".new").exists());
}

#[test]
fn a_read_only_new_file_an_earlier_write_left_does_not_block_the_history() {
    let td = tempfile::tempdir().expect("tempdir");
    let path = td.path().join("history");
    cases::stale_read_only(&cases::sidecar(&path, ".new"));

    write_atomic(&path, &rows("2")).expect("written");

    assert_eq!(read_all(&path).expect("read"), rows("2"));
    assert!(!cases::sidecar(&path, ".new").exists());
}

#[cfg(unix)]
#[test]
fn a_read_only_history_is_replaced_where_unix_allows_it() {
    let td = tempfile::tempdir().expect("tempdir");
    let path = td.path().join("history");
    write_atomic(&path, &rows("1")).expect("written");
    cases::read_only(&path);

    write_atomic(&path, &rows("2")).expect("replaced");

    assert_eq!(read_all(&path).expect("read"), rows("2"));
}

#[cfg(windows)]
#[test]
fn a_read_only_history_is_refused_and_kept() {
    let td = tempfile::tempdir().expect("tempdir");
    let path = td.path().join("history");
    write_atomic(&path, &rows("1")).expect("written");
    cases::read_only(&path);

    assert!(write_atomic(&path, &rows("2")).is_err());

    assert_eq!(read_all(&path).expect("read"), rows("1"));
    assert!(cases::is_read_only(&path));
    assert!(!cases::sidecar(&path, ".new").exists());
    cases::writable_again(&path);
}
