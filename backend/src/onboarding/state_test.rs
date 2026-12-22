//! The record on disk, and the launch's first-ever detection.

use super::*;

fn r(text: &str) -> Release {
    Release::parse(text).expect("a release")
}

#[test]
fn a_saved_record_reads_back() {
    let td = tempfile::tempdir().expect("tempdir");
    let path = path_in(td.path());
    let mut rec = Record::new_install(true, r("0.19.0"));
    rec.seen.insert("watch-order".into());
    rec.flag_on_since.insert("a_feature".into(), r("0.22.1"));
    save(&path, &rec).expect("saved");
    assert_eq!(load(&path), Loaded::Record(rec));
    assert!(
        !path.with_extension("json.tmp").exists(),
        "the temporary file was renamed over the record"
    );
}

#[test]
fn the_record_sits_in_the_state_directory() {
    let dir = Path::new("state");
    assert_eq!(path_in(dir), dir.join("onboarding.json"));
}

#[test]
fn saving_creates_the_state_directory() {
    let td = tempfile::tempdir().expect("tempdir");
    let path = path_in(&td.path().join("not-yet"));
    save(&path, &Record::default()).expect("saved");
    assert!(path.is_file());
}

#[test]
fn no_file_is_absent_and_reads_as_an_updates_empty_record() {
    let td = tempfile::tempdir().expect("tempdir");
    let loaded = load(&path_in(td.path()));
    assert_eq!(loaded, Loaded::Absent);
    assert_eq!(loaded.or_empty(), Record::default());
}

#[test]
fn a_corrupt_file_reads_as_an_updates_empty_record() {
    let td = tempfile::tempdir().expect("tempdir");
    let path = path_in(td.path());
    for bytes in [
        &b"{not json"[..],
        b"null",
        br#"{"seen": "watch-order"}"#,
        br#"{"installed_in": "soon"}"#,
    ] {
        std::fs::write(&path, bytes).expect("written");
        let loaded = load(&path);
        assert_eq!(
            loaded,
            Loaded::Unreadable,
            "{}",
            String::from_utf8_lossy(bytes)
        );
        let empty = loaded.or_empty();
        assert_eq!(empty.installed_in, None);
        assert!(
            !empty.baseline_pending,
            "a corrupt record is not a new install"
        );
    }
}

#[test]
fn a_field_left_out_reads_as_its_default() {
    let td = tempfile::tempdir().expect("tempdir");
    let path = path_in(td.path());
    std::fs::write(&path, br#"{"seen": ["watch-order"]}"#).expect("written");
    let Loaded::Record(rec) = load(&path) else {
        panic!("a record");
    };
    assert!(rec.seen.contains("watch-order"));
    assert_eq!(rec.installed_in, None);
    assert!(rec.flag_on_since.is_empty());
}

#[test]
fn the_profile_existed_when_any_of_its_files_is_there() {
    let td = tempfile::tempdir().expect("tempdir");
    let (a, b) = (td.path().join("history"), td.path().join("config.toml"));
    assert!(!profile_existed(&[&a, &b]));
    std::fs::write(&b, "").expect("written");
    assert!(profile_existed(&[&a, &b]));
}

#[test]
fn a_profile_file_out_of_reach_still_says_the_app_ran_here() {
    // A history on a drive that is not mounted is no sign of a first-ever
    // install, which would mark every tip offered now as seen, for good.
    for case in crate::unreachable_cases::all("history") {
        let history = case.app.join("history");
        std::fs::write(&history, "3\tshow-1\tThe Show\n").expect("written");
        if !case.out_of_reach() {
            continue;
        }
        let never = Path::new("/no/such/config.toml");
        assert!(profile_existed(&[&history, never]), "{}", case.name);
    }
}

#[test]
fn a_record_out_of_reach_is_left_as_it_is_by_the_launch() {
    for case in crate::unreachable_cases::all(FILE_NAME) {
        let path = path_in(&case.app);
        let mut rec = Record::default();
        rec.seen.insert("watch-order".into());
        std::fs::write(&path, serde_json::to_vec(&rec).expect("json")).expect("written");
        if !case.out_of_reach() {
            continue;
        }

        boot(&case.app, true, r("0.20.0"));

        assert!(case.still_linked(), "{}", case.name);
        case.back();
        assert_eq!(load(&path), Loaded::Record(rec), "{}", case.name);
    }
}

#[test]
fn a_first_ever_launch_records_the_release_it_started_on() {
    let td = tempfile::tempdir().expect("tempdir");
    boot(td.path(), false, r("0.19.0"));
    assert_eq!(
        load(&path_in(td.path())),
        Loaded::Record(Record {
            installed_in: Some(r("0.19.0")),
            baseline_pending: true,
            ..Record::default()
        })
    );
}

#[test]
fn an_updates_first_launch_records_no_install() {
    let td = tempfile::tempdir().expect("tempdir");
    boot(td.path(), true, r("0.19.0"));
    assert_eq!(load(&path_in(td.path())), Loaded::Record(Record::default()));
}

#[test]
fn a_later_launch_leaves_the_record_as_it_is() {
    let td = tempfile::tempdir().expect("tempdir");
    let path = path_in(td.path());
    let mut rec = Record::default();
    rec.seen.insert("watch-order".into());
    save(&path, &rec).expect("saved");
    boot(td.path(), false, r("0.20.0"));
    assert_eq!(load(&path), Loaded::Record(rec));
}

#[test]
fn a_corrupt_record_is_left_for_the_next_write_not_replaced_as_a_new_install() {
    let td = tempfile::tempdir().expect("tempdir");
    let path = path_in(td.path());
    std::fs::write(&path, b"{not json").expect("written");
    boot(td.path(), false, r("0.19.0"));
    assert_eq!(load(&path), Loaded::Unreadable);
}

#[test]
fn a_state_folder_that_is_a_file_leaves_the_launch_going() {
    let td = tempfile::tempdir().expect("tempdir");
    // The state directory is a file, so there is no record under it to
    // read or to write. Where reading under a file says "not a
    // directory" (Linux, macOS) the launch takes the record as
    // unreadable and stops before it writes; elsewhere it finds none
    // and the write is what fails. Either way it returns.
    let blocked = td.path().join("state");
    std::fs::write(&blocked, b"").expect("written");
    boot(&blocked, false, r("0.19.0"));
    assert!(
        !matches!(load(&path_in(&blocked)), Loaded::Record(_)),
        "nothing was written, and the launch went on"
    );
}

#[test]
fn a_record_that_cannot_be_written_says_so_in_the_default_log() {
    let td = tempfile::tempdir().expect("tempdir");
    // No record, and a folder where the write's temporary file goes:
    // the launch finds nothing to read and cannot write what it starts
    // with, on every platform. It returns all the same.
    let path = path_in(td.path());
    std::fs::create_dir(path.with_extension("json.tmp")).expect("mkdir");

    let lines = crate::default_log::lines(|| boot(td.path(), false, r("0.19.0")));

    assert_eq!(load(&path), Loaded::Absent, "nothing was written");

    assert!(
        crate::default_log::has(&lines, "could not write the onboarding record"),
        "{lines:#?}"
    );
}

#[test]
fn a_save_leaves_no_temporary_file_and_the_record_whole_on_disk() {
    let td = tempfile::tempdir().expect("tempdir");
    let path = path_in(td.path());
    save(&path, &Record::new_install(false, r("0.19.0"))).expect("saved");
    assert!(!path.with_extension("json.tmp").exists());
    let bytes = std::fs::read(&path).expect("read");
    assert!(serde_json::from_slice::<Record>(&bytes).is_ok());
}

#[test]
fn a_record_write_that_fails_leaves_no_temporary_file_behind() {
    let td = tempfile::tempdir().expect("tempdir");
    let path = path_in(td.path());
    crate::whole_file_cases::folder_at(&path);

    assert!(save(&path, &Record::default()).is_err());

    assert!(!crate::whole_file_cases::sidecar(&path, ".tmp").exists());
}

#[test]
fn a_read_only_temporary_file_an_earlier_write_left_does_not_block_the_record() {
    let td = tempfile::tempdir().expect("tempdir");
    let path = path_in(td.path());
    crate::whole_file_cases::stale_read_only(&crate::whole_file_cases::sidecar(&path, ".tmp"));
    let rec = Record::new_install(true, r("0.19.0"));

    save(&path, &rec).expect("saved");

    assert_eq!(load(&path), Loaded::Record(rec));
    assert!(!crate::whole_file_cases::sidecar(&path, ".tmp").exists());
}

#[cfg(unix)]
#[test]
fn a_read_only_record_is_replaced_where_unix_allows_it() {
    let td = tempfile::tempdir().expect("tempdir");
    let path = path_in(td.path());
    save(&path, &Record::default()).expect("saved");
    crate::whole_file_cases::read_only(&path);
    let rec = Record::new_install(true, r("0.19.0"));

    save(&path, &rec).expect("replaced");

    assert_eq!(load(&path), Loaded::Record(rec));
}

#[cfg(windows)]
#[test]
fn a_read_only_record_is_refused_and_kept() {
    let td = tempfile::tempdir().expect("tempdir");
    let path = path_in(td.path());
    save(&path, &Record::default()).expect("saved");
    crate::whole_file_cases::read_only(&path);

    assert!(save(&path, &Record::new_install(true, r("0.19.0"))).is_err());

    assert_eq!(load(&path), Loaded::Record(Record::default()));
    assert!(crate::whole_file_cases::is_read_only(&path));
    assert!(!crate::whole_file_cases::sidecar(&path, ".tmp").exists());
    crate::whole_file_cases::writable_again(&path);
}

#[test]
fn a_record_that_is_a_link_is_written_through_it() {
    for case in crate::unreachable_cases::linked(FILE_NAME, b"{}") {
        let path = path_in(&case.app);
        let mut rec = Record::default();
        rec.seen.insert("watch-order".into());
        save(&path, &rec).expect("saved");
        assert!(case.still_linked(), "{}", case.name);
        assert_eq!(load(&case.real), Loaded::Record(rec), "{}", case.name);
    }
}
