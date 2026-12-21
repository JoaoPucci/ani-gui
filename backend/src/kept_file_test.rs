//! The reader on its own: what it says of paths with nothing at them.
//! The ways a file is out of reach are each store's cases
//! ([`crate::unreachable_cases`]).

use super::*;

#[test]
fn a_relative_path_with_nothing_on_it_is_missing() {
    let name = format!("no-such-folder-{}/history", std::process::id());
    assert!(missing(Path::new(&name)).expect("told"));
    assert_eq!(read(Path::new(&name)).expect("none"), None);
}

#[test]
fn a_file_that_is_there_is_not_missing_and_reads() {
    let td = tempfile::tempdir().expect("tempdir");
    let path = td.path().join("history");
    std::fs::write(&path, "3\tshow-1\tThe Show\n").expect("written");
    assert!(!missing(&path).expect("told"));
    assert_eq!(
        read_text(&path).expect("read").as_deref(),
        Some("3\tshow-1\tThe Show\n")
    );
}

#[test]
fn a_file_that_is_not_text_is_one_that_could_not_be_read() {
    let td = tempfile::tempdir().expect("tempdir");
    let path = td.path().join("history");
    std::fs::write(&path, [0xff, 0xfe, 0x00]).expect("written");
    let lines = crate::default_log::lines(|| {
        assert_eq!(
            read_text(&path).expect_err("not text").kind(),
            ErrorKind::InvalidData
        );
    });
    assert!(
        crate::default_log::has(&lines, "could not read the file"),
        "{lines:#?}"
    );
}

#[test]
fn a_full_path_that_lost_its_root_says_so() {
    let path = Path::new("/gone/history");
    assert!(root_gone(path).to_string().contains("root of"));
}

#[test]
fn a_write_through_links_that_go_round_fails_and_leaves_them() {
    let td = tempfile::tempdir().expect("tempdir");
    let (one, two) = (td.path().join("history"), td.path().join("other"));
    crate::unreachable_cases::link_file(&two, &one);
    crate::unreachable_cases::link_file(&one, &two);
    let error = replace(&one, ".new", b"rows").expect_err("refused");
    assert!(error.to_string().contains("too many links"), "{error}");
    assert_eq!(std::fs::read_link(&one).expect("still a link"), two);
    assert_eq!(std::fs::read_link(&two).expect("still a link"), one);
}
