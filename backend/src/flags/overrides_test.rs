//! The overrides file, the overlay and when a launch reads them.

use std::ffi::OsStr;

use super::{apply, honoured, parse, read, serialize, with_set, write, Overrides, MAX_BYTES};
use crate::flags::decl::FlagValue;
use crate::flags::resolve::{parse_document, resolve};
use crate::flags::test_decls::{A, B, TEST_DECLS};

fn set(pairs: &[(&'static str, bool)]) -> Overrides {
    pairs.iter().copied().collect()
}

#[test]
fn a_file_of_the_documented_shape_gives_its_declared_values() {
    let got = parse(
        TEST_DECLS,
        br#"{"overrides":{"test_a":true,"test_b":false}}"#,
    );
    assert_eq!(got, set(&[(A, true), (B, false)]));
}

#[test]
fn an_undeclared_name_and_a_value_that_is_not_a_bool_are_skipped_alone() {
    let got = parse(
        TEST_DECLS,
        br#"{"overrides":{"test_a":"true","test_b":true,"nobody":true}}"#,
    );
    assert_eq!(got, set(&[(B, true)]));
}

#[test]
fn anything_not_an_overrides_file_is_no_overrides() {
    let oversized = {
        let mut v = br#"{"overrides":{"test_a":true},"pad":""#.to_vec();
        v.extend(std::iter::repeat_n(b'x', MAX_BYTES));
        v.extend(br#""}"#);
        v
    };
    for bytes in [
        &b""[..],
        b"not json",
        b"[]",
        br#"{"overrides":[]}"#,
        br#"{"flags":{"test_a":true}}"#,
        br#"{"overrides":{"test_a":true}"#,
        &oversized,
    ] {
        assert_eq!(parse(TEST_DECLS, bytes), Overrides::new(), "{bytes:?}");
    }
}

#[test]
fn what_is_written_reads_back() {
    let saved = set(&[(A, true), (B, false)]);
    assert_eq!(parse(TEST_DECLS, &serialize(&saved)), saved);
    assert_eq!(
        parse(TEST_DECLS, &serialize(&Overrides::new())),
        Overrides::new()
    );
}

#[test]
fn an_override_beats_the_decided_value_and_leaves_the_rest() {
    let doc = parse_document(br#"{"flags":{"test_a":true,"test_b":true}}"#).expect("doc");
    let base = resolve(TEST_DECLS, Some(&doc));
    let got = apply(&base, TEST_DECLS, &set(&[(A, false)]));
    assert_eq!(got.get(A), Some(FlagValue::Bool(false)));
    assert_eq!(got.get(B), Some(FlagValue::Bool(true)));
    let off = resolve(TEST_DECLS, None);
    let on = apply(&off, TEST_DECLS, &set(&[(B, true)]));
    assert_eq!(on.get(A), Some(FlagValue::Bool(false)));
    assert_eq!(on.get(B), Some(FlagValue::Bool(true)));
    assert_eq!(apply(&base, TEST_DECLS, &Overrides::new()), base);
}

#[test]
fn setting_a_flag_replaces_its_override_and_none_removes_it() {
    let saved = set(&[(A, true)]);
    assert_eq!(
        with_set(TEST_DECLS, &saved, B, Some(false)),
        Some(set(&[(A, true), (B, false)]))
    );
    assert_eq!(
        with_set(TEST_DECLS, &saved, A, Some(false)),
        Some(set(&[(A, false)]))
    );
    assert_eq!(
        with_set(TEST_DECLS, &saved, A, None),
        Some(Overrides::new())
    );
    assert_eq!(with_set(TEST_DECLS, &saved, B, None), Some(saved.clone()));
    assert_eq!(with_set(TEST_DECLS, &saved, "nobody", Some(true)), None);
}

#[test]
fn a_launch_reads_them_unless_it_is_a_test_run_that_did_not_ask() {
    let one = Some(OsStr::new("1"));
    assert!(honoured(None, None));
    assert!(honoured(Some(OsStr::new("0")), None));
    assert!(honoured(Some(OsStr::new("")), one));
    assert!(!honoured(one, None));
    assert!(!honoured(one, Some(OsStr::new("0"))));
    assert!(!honoured(one, Some(OsStr::new(""))));
    assert!(honoured(one, one));
}

#[test]
fn the_file_is_written_whole_and_read_back() {
    let td = tempfile::tempdir().expect("tempdir");
    let path = td.path().join("config").join("flag-overrides.json");
    assert_eq!(read(&path, TEST_DECLS), Overrides::new());
    let saved = set(&[(A, true)]);
    write(&path, &saved).expect("write");
    assert_eq!(read(&path, TEST_DECLS), saved);
    write(&path, &Overrides::new()).expect("write");
    assert_eq!(read(&path, TEST_DECLS), Overrides::new());
    let leftovers: Vec<_> = std::fs::read_dir(path.parent().expect("dir"))
        .expect("dir")
        .map(|e| e.expect("entry").file_name())
        .collect();
    assert_eq!(
        leftovers,
        vec![std::ffi::OsString::from("flag-overrides.json")]
    );
}

#[test]
fn a_write_that_cannot_land_is_an_error() {
    let td = tempfile::tempdir().expect("tempdir");
    let blocker = td.path().join("file");
    std::fs::write(&blocker, b"x").expect("write");
    assert!(write(&blocker.join("flag-overrides.json"), &set(&[(A, true)])).is_err());
}

#[test]
fn an_overrides_write_that_fails_leaves_no_part_file_behind() {
    let td = tempfile::tempdir().expect("tempdir");
    let path = td.path().join("flag-overrides.json");
    crate::whole_file_cases::folder_at(&path);

    assert!(write(&path, &set(&[(A, true)])).is_err());

    assert!(!crate::whole_file_cases::sidecar(&path, ".part").exists());
}

#[test]
fn a_read_only_part_file_an_earlier_write_left_does_not_block_the_overrides() {
    let td = tempfile::tempdir().expect("tempdir");
    let path = td.path().join("flag-overrides.json");
    crate::whole_file_cases::stale_read_only(&crate::whole_file_cases::sidecar(&path, ".part"));

    write(&path, &set(&[(A, true)])).expect("written");

    assert_eq!(read(&path, TEST_DECLS), set(&[(A, true)]));
    assert!(!crate::whole_file_cases::sidecar(&path, ".part").exists());
}

#[cfg(unix)]
#[test]
fn read_only_overrides_are_replaced_where_unix_allows_it() {
    let td = tempfile::tempdir().expect("tempdir");
    let path = td.path().join("flag-overrides.json");
    write(&path, &set(&[(A, true)])).expect("written");
    crate::whole_file_cases::read_only(&path);

    write(&path, &set(&[(B, false)])).expect("replaced");

    assert_eq!(read(&path, TEST_DECLS), set(&[(B, false)]));
}

#[cfg(windows)]
#[test]
fn read_only_overrides_are_refused_and_kept() {
    let td = tempfile::tempdir().expect("tempdir");
    let path = td.path().join("flag-overrides.json");
    write(&path, &set(&[(A, true)])).expect("written");
    crate::whole_file_cases::read_only(&path);

    assert!(write(&path, &set(&[(B, false)])).is_err());

    assert_eq!(read(&path, TEST_DECLS), set(&[(A, true)]));
    assert!(crate::whole_file_cases::is_read_only(&path));
    assert!(!crate::whole_file_cases::sidecar(&path, ".part").exists());
    crate::whole_file_cases::writable_again(&path);
}
