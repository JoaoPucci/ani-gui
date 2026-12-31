//! Replacing a file whole: what every writer that goes through
//! [`super::replace`] is promised, on Linux and Windows alike.

use super::*;

use std::path::PathBuf;

use crate::whole_file_cases as cases;

/// A directory to write in and the file to replace in it.
fn target() -> (tempfile::TempDir, PathBuf) {
    let td = tempfile::tempdir().expect("tempdir");
    let path = td.path().join("state.json");
    (td, path)
}

/// The sidecar the tests write through.
const SUFFIX: &str = ".tmp";

fn sidecar_of(path: &Path) -> PathBuf {
    cases::sidecar(path, SUFFIX)
}

/// `lines` without the terminal colours the log may carry, so a field
/// reads as `name=value`.
fn plain(lines: &[String]) -> Vec<String> {
    lines
        .iter()
        .map(|line| {
            let mut out = String::new();
            let mut chars = line.chars();
            while let Some(c) = chars.next() {
                if c == '\u{1b}' {
                    chars.by_ref().find(|&c| c == 'm');
                } else {
                    out.push(c);
                }
            }
            out
        })
        .collect()
}

#[test]
fn a_write_puts_the_bytes_at_the_path_and_leaves_no_sidecar() {
    let (_td, path) = target();
    replace(&path, SUFFIX, b"first").expect("written");
    replace(&path, SUFFIX, b"second, longer").expect("replaced");
    assert_eq!(std::fs::read(&path).expect("read"), b"second, longer");
    assert!(!sidecar_of(&path).exists(), "the sidecar became the file");
}

#[test]
fn a_write_creates_the_folders_it_needs() {
    let td = tempfile::tempdir().expect("tempdir");
    let path = td.path().join("not").join("yet").join("state.json");
    replace(&path, SUFFIX, b"here").expect("written");
    assert_eq!(std::fs::read(&path).expect("read"), b"here");
}

#[test]
fn a_failed_write_leaves_no_sidecar_and_what_was_there_whole() {
    let (_td, path) = target();
    cases::folder_at(&path);

    let error = replace(&path, SUFFIX, b"never lands").expect_err("a folder is not replaced");

    assert!(!sidecar_of(&path).exists(), "the failed write cleaned up");
    assert_eq!(
        std::fs::read(path.join("keep")).expect("still there"),
        b"inside"
    );
    assert!(
        error.to_string().contains(&path.display().to_string()),
        "the error names the file: {error}"
    );
}

#[test]
fn a_failure_reaches_the_default_log_with_the_path_and_the_reason() {
    let (_td, path) = target();
    cases::folder_at(&path);

    let lines = crate::default_log::lines(|| {
        let _ = replace(&path, SUFFIX, b"never lands");
    });

    assert!(
        crate::default_log::has(&lines, "could not replace the file"),
        "{lines:#?}"
    );
    assert!(
        crate::default_log::has(&lines, &path.display().to_string()),
        "the line names the file: {lines:#?}"
    );
    assert!(
        plain(&lines).iter().any(|l| l.contains("step=rename")),
        "the line says which step failed: {lines:#?}"
    );
}

/// A failed write of `path`, run under the default log: what was
/// logged, and the error returned.
fn failed(path: &Path) -> (Vec<String>, Error) {
    let mut outcome = None;
    let lines = crate::default_log::lines(|| outcome = Some(replace(path, SUFFIX, b"never lands")));
    let error = outcome.expect("ran").expect_err("the write fails");
    (lines, error)
}

/// Whether `lines` hold the failure line for `step`, naming `file` as
/// the file that step acted on and saying whether it was read-only.
/// The fields are matched side by side, so a line naming a longer path
/// that starts with `file`'s, or another step, does not count.
fn logged(lines: &[String], step: &str, file: &Path, read_only: bool) -> bool {
    let fields = format!("path={} step={step} read_only={read_only} ", file.display());
    plain(lines)
        .iter()
        .any(|l| l.contains("could not replace the file") && l.contains(&fields))
}

/// `path` writable again, so the test's folder can be removed.
fn writable_again(path: &Path) {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o755)).expect("writable");
    }
    #[cfg(windows)]
    cases::writable_again(path);
}

/// The error returned names the step and the same file the line does.
fn names(error: &Error, step: &str, file: &Path) -> bool {
    error
        .to_string()
        .starts_with(&format!("{step} at {}: ", file.display()))
}

/// Each step's failure names the file that step acted on, and whether
/// that file was read-only when it failed. Creating the folder acts on
/// the folder: a file where it would go is what the line names, not
/// the file the write was for.
#[test]
fn a_folder_that_cannot_be_created_is_the_file_named() {
    let td = tempfile::tempdir().expect("tempdir");
    let blocker = td.path().join("blocker");
    std::fs::write(&blocker, b"a file where the folder goes").expect("blocker");
    let path = blocker.join("state.json");

    let (lines, error) = failed(&path);

    assert!(
        logged(&lines, "create the folder", &blocker, false),
        "{lines:#?}"
    );
    assert!(names(&error, "create the folder", &blocker), "{error}");
}

/// A stale sidecar that cannot be cleared, a read-only folder at its
/// name, is what the line names, read-only as it is: not the file the
/// write was for, which is neither.
#[test]
fn a_stale_sidecar_that_cannot_be_cleared_is_the_file_named() {
    let (_td, path) = target();
    std::fs::write(&path, b"old").expect("old file");
    let sidecar = sidecar_of(&path);
    std::fs::create_dir(&sidecar).expect("mkdir");
    cases::read_only(&sidecar);

    let (lines, error) = failed(&path);

    writable_again(&sidecar);
    assert!(
        logged(&lines, "clear an unfinished write", &sidecar, true),
        "{lines:#?}"
    );
    assert!(
        names(&error, "clear an unfinished write", &sidecar),
        "{error}"
    );
    assert_eq!(std::fs::read(&path).expect("read"), b"old");
}

/// A sidecar the folder will not let be created is what the line
/// names, and nothing is there to be read-only; the file the write was
/// for, read-only here, is not the one named. Unix only, as a folder's
/// mode is how the test refuses the creation; a process run as root
/// creates it anyway, so it checks nothing there.
#[cfg(unix)]
#[test]
fn a_sidecar_that_cannot_be_created_is_the_file_named() {
    use std::os::unix::fs::PermissionsExt;
    let (td, path) = target();
    std::fs::write(&path, b"old").expect("old file");
    cases::read_only(&path);
    let mode = |m| std::fs::set_permissions(td.path(), std::fs::Permissions::from_mode(m));
    mode(0o555).expect("a folder nothing can be created in");
    if std::fs::write(td.path().join("probe"), b"").is_ok() {
        mode(0o755).expect("writable again");
        return;
    }

    let (lines, error) = failed(&path);

    mode(0o755).expect("writable again");
    let sidecar = sidecar_of(&path);
    assert!(
        logged(&lines, "create the sidecar", &sidecar, false),
        "{lines:#?}"
    );
    assert!(names(&error, "create the sidecar", &sidecar), "{error}");
}

/// The rename acts on the file the write is for: a read-only folder in
/// its place is what the line names, read-only.
#[test]
fn a_rename_that_fails_names_the_file_it_would_replace() {
    let (_td, path) = target();
    cases::folder_at(&path);
    cases::read_only(&path);

    let (lines, error) = failed(&path);

    writable_again(&path);
    assert!(logged(&lines, "rename", &path, true), "{lines:#?}");
    assert!(names(&error, "rename", &path), "{error}");
}

#[test]
fn a_read_only_sidecar_an_earlier_write_left_does_not_block_the_next() {
    let (_td, path) = target();
    std::fs::write(&path, b"old").expect("old file");
    let stale = sidecar_of(&path);
    cases::stale_read_only(&stale);

    replace(&path, SUFFIX, b"new").expect("the stale sidecar is cleared");

    assert_eq!(std::fs::read(&path).expect("read"), b"new");
    assert!(!stale.exists());
}

#[test]
fn a_writable_sidecar_an_earlier_write_left_is_replaced_too() {
    let (_td, path) = target();
    std::fs::write(sidecar_of(&path), b"a much longer half-finished write").expect("stale");
    replace(&path, SUFFIX, b"new").expect("written");
    assert_eq!(std::fs::read(&path).expect("read"), b"new");
    assert!(!sidecar_of(&path).exists());
}

#[test]
fn a_folder_at_the_sidecar_is_not_ours_to_remove_and_the_write_fails() {
    let (_td, path) = target();
    std::fs::write(&path, b"old").expect("old file");
    let sidecar = sidecar_of(&path);
    std::fs::create_dir(&sidecar).expect("mkdir");

    replace(&path, SUFFIX, b"new").expect_err("the folder stays in the way");

    assert!(sidecar.is_dir(), "a folder is left alone");
    assert_eq!(std::fs::read(&path).expect("read"), b"old");
}

/// A link at the sidecar's name is cleared like any file: the write
/// does not follow it out of the folder.
#[cfg(unix)]
#[test]
fn a_link_at_the_sidecar_is_removed_and_what_it_points_at_is_untouched() {
    let (td, path) = target();
    let outside = td.path().join("elsewhere");
    std::fs::write(&outside, b"not the app's").expect("outside");
    std::os::unix::fs::symlink(&outside, sidecar_of(&path)).expect("link");

    replace(&path, SUFFIX, b"new").expect("written");

    assert_eq!(std::fs::read(&outside).expect("read"), b"not the app's");
    assert_eq!(std::fs::read(&path).expect("read"), b"new");
    assert!(!std::fs::symlink_metadata(&path)
        .expect("meta")
        .file_type()
        .is_symlink());
}

/// Unix asks the folder, not the file, whether a rename may replace
/// it: a read-only file is replaced, as it always was, and nothing
/// clears or sets a mode.
#[cfg(unix)]
#[test]
fn a_read_only_file_is_replaced_where_unix_allows_it() {
    let (_td, path) = target();
    std::fs::write(&path, b"old").expect("old file");
    cases::read_only(&path);

    replace(&path, SUFFIX, b"new").expect("replaced");

    assert_eq!(std::fs::read(&path).expect("read"), b"new");
    assert!(!sidecar_of(&path).exists());
}

/// Windows refuses a rename over a read-only file. The attribute is
/// the user's (a copy from read-only media, a restored backup), so it
/// is kept: the write fails, the file stays as it was, the sidecar is
/// removed, and the log says which file and why.
#[cfg(windows)]
#[test]
fn a_read_only_file_is_refused_kept_and_reported() {
    let (_td, path) = target();
    std::fs::write(&path, b"old").expect("old file");
    cases::read_only(&path);

    let mut outcome = None;
    let lines = crate::default_log::lines(|| outcome = Some(replace(&path, SUFFIX, b"new")));
    let error = outcome
        .expect("ran")
        .expect_err("Windows refuses the rename");

    assert_eq!(error.kind(), std::io::ErrorKind::PermissionDenied);
    assert_eq!(std::fs::read(&path).expect("read"), b"old");
    assert!(
        cases::is_read_only(&path),
        "the attribute is the user's and stays"
    );
    assert!(!sidecar_of(&path).exists());
    assert!(
        plain(&lines).iter().any(|l| l.contains("read_only=true")),
        "{lines:#?}"
    );
    assert!(
        crate::default_log::has(&lines, &path.display().to_string()),
        "{lines:#?}"
    );
    cases::writable_again(&path);
}

/// Writers of one file in this process take turns: one's cleanup never
/// removes the sidecar another is writing, and the file is always one
/// write whole.
#[test]
fn writers_of_one_file_take_turns() {
    let (_td, path) = target();
    let bodies: Vec<Vec<u8>> = (0..8u8)
        .map(|i| vec![b'a' + i; 1 + usize::from(i) * 4096])
        .collect();
    std::thread::scope(|scope| {
        for body in &bodies {
            let path = &path;
            scope.spawn(move || {
                for _ in 0..20 {
                    replace(path, SUFFIX, body).expect("every write lands");
                }
            });
        }
    });
    let landed = std::fs::read(&path).expect("read");
    assert!(bodies.contains(&landed), "one write, whole");
    assert!(!sidecar_of(&path).exists());
}

#[test]
fn the_async_form_writes_the_same_way() {
    let (_td, path) = target();
    let runtime = tokio::runtime::Builder::new_current_thread()
        .build()
        .expect("runtime");
    runtime
        .block_on(replace_async(path.clone(), SUFFIX, b"async".to_vec()))
        .expect("written");
    assert_eq!(std::fs::read(&path).expect("read"), b"async");
    assert!(!sidecar_of(&path).exists());
}

proptest::proptest! {
    #![proptest_config(proptest::prelude::ProptestConfig::with_cases(64))]

    /// The sidecar sits in the file's own folder, so the rename never
    /// crosses a volume, and is the file's whole name with the suffix
    /// after it: a dot in the name is kept, not taken for an extension.
    #[test]
    fn the_sidecar_is_the_name_and_the_suffix_beside_the_file(
        dirs in proptest::collection::vec("[a-z0-9]{1,8}", 0..3),
        name in "[A-Za-z0-9_-]{1,12}(\\.[a-z]{1,4}){0,2}",
        suffix in "\\.[a-z]{1,5}",
    ) {
        let parent: PathBuf = dirs.iter().collect();
        let path = parent.join(&name);
        let got = sidecar(&path, &suffix);
        let expected = format!("{name}{suffix}");
        proptest::prop_assert_eq!(got.parent(), path.parent());
        proptest::prop_assert_eq!(
            got.file_name().and_then(|n| n.to_str()),
            Some(expected.as_str())
        );
    }

    /// Whatever the bytes, the file holds exactly them afterwards.
    #[test]
    fn any_bytes_read_back_as_written(bytes in proptest::collection::vec(proptest::num::u8::ANY, 0..2048)) {
        let (_td, path) = target();
        std::fs::write(&path, b"before").expect("old file");
        replace(&path, SUFFIX, &bytes).expect("written");
        proptest::prop_assert_eq!(std::fs::read(&path).expect("read"), bytes);
        proptest::prop_assert!(!sidecar_of(&path).exists());
    }
}
