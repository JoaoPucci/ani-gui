//! The self-check's record on this install: the sampler's counter and
//! offset, what the checks found, and the full-check mark, kept in the
//! state directory.

use std::cell::Cell;

use super::*;
use crate::sources::registry::ORDER;

fn hit(at: u64, episode: &str) -> Hit {
    Hit {
        at,
        kitsu_id: "7".into(),
        title: "Show 7".into(),
        episode: episode.into(),
    }
}

#[test]
fn the_offset_is_drawn_once_and_the_plays_sampled_follow_it() {
    let mut watched = Watched::default();
    let draws = Cell::new(0);
    let taken: Vec<usize> = (0..45)
        .filter(|_| {
            watched.counted(|| {
                draws.set(draws.get() + 1);
                18
            })
        })
        .collect();
    // Offset 18: the third play counted completes the first run.
    assert_eq!(taken, vec![2, 22, 42]);
    assert_eq!(draws.get(), 1, "drawn at the first play alone");
    assert_eq!(watched.offset, Some(18));
    assert_eq!(watched.seen, 45);
    assert_eq!(watched.sampled, 3);
}

#[test]
fn what_a_check_found_is_counted_and_a_hit_kept_with_the_first_moment() {
    let mut watched = Watched::default();
    watched.found(Found::Clean);
    watched.found(Found::Clean);
    watched.found(Found::Unknown);
    assert_eq!((watched.clean, watched.unknown), (2, 1));
    assert_eq!(watched.full_check_since, None, "nothing found yet");
    watched.found(Found::Hit(hit(100, "1")));
    watched.found(Found::Hit(hit(200, "2")));
    assert_eq!(watched.hits, vec![hit(100, "1"), hit(200, "2")]);
    assert_eq!(
        watched.full_check_since,
        Some(100),
        "under the full check since the first hit"
    );
}

#[test]
fn no_record_counts_nothing_and_puts_no_source_under_the_full_check() {
    let dir = tempfile::tempdir().expect("dir");
    assert_eq!(read(dir.path()), Record::default());
    for id in ORDER {
        assert_eq!(under_full_check(dir.path(), *id), None);
    }
}

#[test]
fn counts_are_kept_per_source_and_the_offset_outlives_the_launch() {
    let dir = tempfile::tempdir().expect("dir");
    let (first, second) = (ORDER[0], ORDER[1]);
    // Offset 19 samples the second play.
    assert!(!count_drawing(dir.path(), first, || 19));
    assert!(count_drawing(dir.path(), first, || panic!("drawn once")));
    assert!(!count_drawing(dir.path(), second, || 5));
    let kept = read(dir.path());
    let of = |id: SourceId| kept.sources.get(id.label()).cloned().unwrap_or_default();
    assert_eq!(
        (of(first).offset, of(first).seen, of(first).sampled),
        (Some(19), 2, 1)
    );
    assert_eq!((of(second).offset, of(second).seen), (Some(5), 1));
    assert!(path_in(dir.path()).is_file());
}

#[test]
fn a_hit_puts_its_source_under_the_full_check_and_no_other() {
    let dir = tempfile::tempdir().expect("dir");
    record(dir.path(), ORDER[0], Found::Clean);
    assert_eq!(under_full_check(dir.path(), ORDER[0]), None);
    record(dir.path(), ORDER[0], Found::Hit(hit(1_765_000_000, "1")));
    assert_eq!(under_full_check(dir.path(), ORDER[0]), Some(1_765_000_000));
    assert_eq!(under_full_check(dir.path(), ORDER[1]), None);
    let kept = read(dir.path());
    let watched = &kept.sources[ORDER[0].label()];
    assert_eq!(watched.clean, 1);
    assert_eq!(watched.hits, vec![hit(1_765_000_000, "1")]);
}

#[test]
fn a_record_that_does_not_parse_is_kept_aside_and_a_new_one_started() {
    let dir = tempfile::tempdir().expect("dir");
    std::fs::write(path_in(dir.path()), b"{ not json").expect("seed");
    assert_eq!(read(dir.path()), Record::default());
    assert_eq!(
        under_full_check(dir.path(), ORDER[0]),
        Some(0),
        "what it held cannot be known: every source is checked"
    );
    assert!(
        !path_in(dir.path()).with_extension("json.bad").exists(),
        "a read alone moves nothing"
    );
    assert!(
        count_drawing(dir.path(), ORDER[0], || 7),
        "the new record rechecks the source: its play is counted and checked"
    );
    let mut rechecking = checking_every_trusted_source();
    let counted = rechecking
        .sources
        .entry(ORDER[0].label().to_string())
        .or_default();
    (counted.offset, counted.seen, counted.sampled) = (Some(7), 1, 1);
    assert_eq!(read(dir.path()), rechecking);
    assert_eq!(
        std::fs::read(path_in(dir.path()).with_extension("json.bad")).expect("kept aside"),
        b"{ not json",
        "what could not be parsed is kept, not written over"
    );
}

/// The record a write starts in place of one that did not parse: the
/// hits it held cannot be known, so every source whose dub is trusted
/// is rechecked, every counted play checked, from no clean check yet.
/// Changed from putting each under the full check for good, on the
/// maintainer's answer: check, then trust again.
pub(super) fn checking_every_trusted_source() -> Record {
    let mut record = Record::default();
    for id in ORDER
        .iter()
        .filter(|id| id.descriptor().trusts.dub_same_as_sub.is_trusted())
    {
        record.sources.insert(
            id.label().to_string(),
            Watched {
                rechecking: Some(0),
                ..Watched::default()
            },
        );
    }
    record
}

#[tokio::test]
async fn a_play_reading_a_record_that_does_not_parse_sets_it_aside_for_one_that_rechecks() {
    // Plays only read the record, and a play of a source under the full
    // check counts nothing: left in place, an unparseable record would
    // never be written again, and every trusted source checked for
    // good with Diagnostics showing nothing. The play's read sets it
    // aside, and the new record says what is in force: every trusted
    // source rechecked, not under the full check.
    let dir = tempfile::tempdir().expect("dir");
    std::fs::write(path_in(dir.path()), b"{ not json").expect("seed");
    assert_eq!(
        under_full_check_in_turn(dir.path().to_path_buf(), ORDER[0]).await,
        None,
        "rechecked: its plays are counted, and every one checked"
    );
    assert_eq!(read(dir.path()), checking_every_trusted_source());
    assert_eq!(under_full_check(dir.path(), ORDER[0]), None);
    assert_eq!(
        read(dir.path()).sources.get(ORDER[1].label()),
        None,
        "the second's dub is checked anyway: not named"
    );
    assert_eq!(
        std::fs::read(path_in(dir.path()).with_extension("json.bad")).expect("kept aside"),
        b"{ not json"
    );
}

#[test]
fn a_count_for_a_source_under_the_full_check_is_refused() {
    // Read with the count in one turn: a hit kept by another play
    // between a play's full-check read and its count stops the count.
    let dir = tempfile::tempdir().expect("dir");
    let mut caught = Record::default();
    caught.sources.insert(
        ORDER[0].label().to_string(),
        Watched {
            offset: Some(0),
            full_check_since: Some(5),
            ..Watched::default()
        },
    );
    std::fs::write(
        path_in(dir.path()),
        serde_json::to_vec(&caught).expect("record"),
    )
    .expect("seed");
    assert_eq!(
        count_kept_drawing(dir.path(), ORDER[0], || 0),
        Count::UnderFullCheck,
        "refused, not lost: the play's file is still to be checked"
    );
    assert!(!count_drawing(dir.path(), ORDER[0], || 0));
    assert_eq!(read(dir.path()), caught, "nothing counted");
}

#[test]
fn a_record_set_aside_whose_replacement_cannot_be_written_stays_in_place() {
    // Set aside by copy, replaced only once the new record is on disk:
    // a failed write leaves no gap in which no record is read and every
    // source is trusted again.
    let dir = tempfile::tempdir().expect("dir");
    std::fs::write(path_in(dir.path()), b"{ not json").expect("seed");
    std::fs::create_dir(path_in(dir.path()).with_extension("json.tmp")).expect("in the way");
    let lines = crate::default_log::lines(|| {
        assert!(!count_drawing(dir.path(), ORDER[0], || 0));
    });
    assert_eq!(
        std::fs::read(path_in(dir.path())).expect("still there"),
        b"{ not json"
    );
    assert_eq!(
        under_full_check(dir.path(), ORDER[0]),
        Some(UNREADABLE_SINCE)
    );
    assert!(
        lines.iter().map(|line| plain(line)).any(|line| {
            line.contains("could not replace the file")
                && line.contains("dub-self-check.json.tmp step=clear an unfinished write ")
        }),
        "the refusal names the temporary file its step acted on: {lines:?}"
    );
}

/// A record the process may not read, a read error other than there
/// being none, is never written over: a write would replace what was
/// counted and found with a record that counted nothing. Unix only, as
/// a file's mode is how the test denies the read; and a process that
/// reads it anyway, run as root, cannot be denied, so it checks nothing
/// there.
#[cfg(unix)]
#[test]
fn a_record_that_cannot_be_read_is_never_written_over() {
    use std::os::unix::fs::PermissionsExt;
    let dir = tempfile::tempdir().expect("dir");
    let path = path_in(dir.path());
    let mut kept = Record::default();
    kept.sources.insert(
        ORDER[0].label().to_string(),
        Watched {
            seen: 7,
            offset: Some(3),
            ..Watched::default()
        },
    );
    let bytes = serde_json::to_vec(&kept).expect("record");
    std::fs::write(&path, &bytes).expect("seed");
    std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o000)).expect("deny");
    if std::fs::read(&path).is_ok() {
        return;
    }
    assert_eq!(
        under_full_check(dir.path(), ORDER[0]),
        Some(0),
        "a record that cannot be read leaves no source trusted"
    );
    let play_read = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .expect("a runtime")
        .block_on(under_full_check_in_turn(dir.path().to_path_buf(), ORDER[0]));
    assert_eq!(play_read, Some(0), "a play's read too");
    assert!(
        !path_in(dir.path()).with_extension("json.bad").exists(),
        "nothing set aside that could not be read"
    );
    assert!(
        !count_drawing(dir.path(), ORDER[0], || 0),
        "nothing counted"
    );
    record(dir.path(), ORDER[0], Found::Clean);
    std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o600)).expect("allow");
    assert_eq!(
        std::fs::read(&path).expect("the record"),
        bytes,
        "unchanged"
    );
}

#[test]
fn a_count_that_cannot_be_kept_samples_nothing() {
    // The state directory's place holds a file: nothing can be written
    // under it, so the counter never moves, and an offset that would
    // take the first play must not take every one.
    let dir = tempfile::tempdir().expect("dir");
    let blocked = dir.path().join("state");
    std::fs::write(&blocked, b"").expect("a file in the way");
    for _ in 0..3 {
        assert!(!count_drawing(&blocked, ORDER[0], || 0));
    }
}

#[test]
fn a_write_leaves_no_temporary_file_beside_the_record() {
    let dir = tempfile::tempdir().expect("dir");
    record(dir.path(), ORDER[0], Found::Unknown);
    let names: Vec<String> = std::fs::read_dir(dir.path())
        .expect("listing")
        .map(|entry| {
            entry
                .expect("entry")
                .file_name()
                .to_string_lossy()
                .into_owned()
        })
        .collect();
    assert_eq!(names, vec![FILE_NAME.to_string()]);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn counts_asked_together_are_kept_in_the_order_asked_and_none_is_lost() {
    let dir = tempfile::tempdir().expect("dir");
    let asked = (0..40).map(|_| counted_drawing(dir.path().to_path_buf(), ORDER[0], || 0));
    let taken = futures_util::future::join_all(asked).await;
    let want: Vec<bool> = (0..40).map(|n| n % 20 == 0).collect();
    assert_eq!(
        taken, want,
        "offset 0 samples the plays asked first and twenty-first"
    );
    let kept = read(dir.path()).sources[ORDER[0].label()].clone();
    assert_eq!((kept.seen, kept.sampled), (40, 2));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_count_and_a_found_asked_together_are_both_kept() {
    let dir = tempfile::tempdir().expect("dir");
    let (count, found) = tokio::join!(
        counted_drawing(dir.path().to_path_buf(), ORDER[0], || 0),
        recorded(
            dir.path().to_path_buf(),
            ORDER[0],
            Found::Hit(hit(1_765_000_000, "1"))
        ),
    );
    let ((), sampled) = (found, count);
    assert!(sampled);
    let kept = read(dir.path()).sources[ORDER[0].label()].clone();
    assert_eq!((kept.seen, kept.sampled, kept.hits.len()), (1, 1, 1));
    assert_eq!(kept.full_check_since, Some(1_765_000_000));
}

/// A record that was read-only when it was set aside, one restored from
/// a backup say, must not leave a `.bad` that the next set-aside cannot
/// replace: every write would be refused from then on. Unix only, as a
/// file's mode is how the test makes the record read-only; a process
/// run as root writes it anyway, so it checks nothing there.
#[cfg(unix)]
#[test]
fn a_read_only_record_set_aside_leaves_a_bad_copy_the_next_one_replaces() {
    use std::os::unix::fs::PermissionsExt;
    let dir = tempfile::tempdir().expect("dir");
    let path = path_in(dir.path());
    std::fs::write(&path, b"{ not json").expect("seed");
    std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o444)).expect("read-only");
    let _ = count_drawing(dir.path(), ORDER[0], || 0);
    let bad = path.with_extension("json.bad");
    if std::fs::OpenOptions::new().write(true).open(&bad).is_ok() {
        // Writable: as it should be, or run as root.
        std::fs::write(&path, b"{ again").expect("broken again");
        let _ = count_drawing(dir.path(), ORDER[0], || 0);
        assert_eq!(std::fs::read(&bad).expect("kept aside"), b"{ again");
        return;
    }
    panic!("the copy set aside is read-only: the next set-aside cannot replace it");
}

/// `path` made read-only, on either platform; `false` when it can be
/// opened for writing even so, as a process run as root can on Unix,
/// so that a test it would check nothing in returns.
fn made_read_only(path: &std::path::Path) -> bool {
    let mut permissions = std::fs::metadata(path).expect("there").permissions();
    permissions.set_readonly(true);
    std::fs::set_permissions(path, permissions).expect("read-only");
    std::fs::OpenOptions::new().write(true).open(path).is_err()
}

/// A `.bad` copy already read-only, one an earlier build left or a
/// backup restored. On Unix a rename does not ask the file it replaces,
/// so the next set-aside replaces it. Changed from replacing it on
/// every platform: a read-only file is left alone where the platform
/// refuses it (see the Windows test below).
#[cfg(unix)]
#[test]
fn a_read_only_bad_copy_is_replaced_by_the_next_set_aside_on_unix() {
    let dir = tempfile::tempdir().expect("dir");
    let path = path_in(dir.path());
    let bad = path.with_extension("json.bad");
    std::fs::write(&bad, b"{ older").expect("an older copy");
    if !made_read_only(&bad) {
        return;
    }
    std::fs::write(&path, b"{ not json").expect("seed");
    let _ = count_drawing(dir.path(), ORDER[0], || 0);
    assert_eq!(std::fs::read(&bad).expect("kept aside"), b"{ not json");
    assert_eq!(
        readable(dir.path()).map(|r| r.sources[ORDER[0].label()].rechecking),
        Ok(Some(0)),
        "the record replaced"
    );
}

/// On Windows a read-only `.bad` copy refuses the rename over it, and
/// is left alone, as Chromium's file writer, VS Code, and the
/// `atomicwrites` and `tempfile` crates leave a read-only destination:
/// the set-aside is refused and logged, the record stays as it was,
/// and every source stays under the full check while it cannot be had.
#[cfg(windows)]
#[test]
fn a_read_only_bad_copy_refuses_the_set_aside_on_windows_and_is_left_alone() {
    let dir = tempfile::tempdir().expect("dir");
    let path = path_in(dir.path());
    let bad = path.with_extension("json.bad");
    std::fs::write(&bad, b"{ older").expect("an older copy");
    if !made_read_only(&bad) {
        return;
    }
    std::fs::write(&path, b"{ not json").expect("seed");
    let lines = crate::default_log::lines(|| {
        let _ = count_drawing(dir.path(), ORDER[0], || 0);
    });
    assert_eq!(std::fs::read(&bad).expect("left alone"), b"{ older");
    assert!(
        std::fs::metadata(&bad)
            .expect("there")
            .permissions()
            .readonly(),
        "still read-only"
    );
    assert_eq!(std::fs::read(&path).expect("the record"), b"{ not json");
    assert_eq!(
        under_full_check(dir.path(), ORDER[0]),
        Some(UNREADABLE_SINCE)
    );
    assert!(
        refused(&lines, "dub-self-check.json.bad", true),
        "refused, and said so: {lines:?}"
    );
}

/// `line` without its terminal colours.
fn plain(line: &str) -> String {
    crate::spawn::strip_ansi(line.as_bytes())
}

/// Whether `lines` hold a refused write of the file named `name`, at
/// the rename, saying whether it was read-only. The fields are matched
/// side by side, so the record's name does not match its `.tmp`.
fn refused(lines: &[String], name: &str, read_only: bool) -> bool {
    let fields = format!("{name} step=rename read_only={read_only} ");
    lines
        .iter()
        .map(|line| plain(line))
        .any(|line| line.contains("could not replace the file") && line.contains(&fields))
}

/// A write refused is logged with the file's path, the step that
/// failed, the reason, and whether the file in the way was read-only.
/// Here a directory takes the `.bad` copy's place: refused, not
/// read-only. The set-aside it refuses is logged as refused, at a
/// play's read as at a count, and the record, which was read, is never
/// said to be unread or kept aside.
#[test]
fn a_refused_write_is_logged_with_its_path_step_and_reason() {
    let dir = tempfile::tempdir().expect("dir");
    let path = path_in(dir.path());
    std::fs::write(&path, b"{ not json").expect("seed");
    std::fs::create_dir(path.with_extension("json.bad")).expect("in the way");
    let lines = crate::default_log::lines(|| {
        let _ = under_full_check_setting_aside(dir.path(), ORDER[0]);
        let _ = count_drawing(dir.path(), ORDER[0], || 0);
    });
    assert!(
        refused(&lines, "dub-self-check.json.bad", false),
        "refused, and said so: {lines:?}"
    );
    assert!(
        lines
            .iter()
            .map(|line| plain(line))
            .any(|line| line.contains("could not replace the file") && line.contains("error=")),
        "with the reason: {lines:?}"
    );
    assert!(
        !lines
            .iter()
            .map(|line| plain(line))
            .any(|line| line.contains("is kept aside") || line.contains("could not be read")),
        "a set-aside refused is not said to have kept the record aside, nor the record unread: {lines:?}"
    );
    assert!(
        lines.iter().map(|line| plain(line)).any(|line| {
            line.contains("could not be set aside")
                && line.contains("error=rename at ")
                && line.contains("dub-self-check.json.bad: ")
        }),
        "the set-aside said refused, with the step and the file: {lines:?}"
    );
}

/// A read-only temporary file left beside the record, by a write cut
/// short, must not refuse every later write.
#[test]
fn a_read_only_leftover_temporary_file_does_not_refuse_a_write() {
    let dir = tempfile::tempdir().expect("dir");
    let tmp = path_in(dir.path()).with_extension("json.tmp");
    std::fs::write(&tmp, b"{ cut short").expect("left over");
    if !made_read_only(&tmp) {
        return;
    }
    record(dir.path(), ORDER[0], Found::Unknown);
    assert_eq!(read(dir.path()).sources[ORDER[0].label()].unknown, 1);
}

/// A read-only record is replaced by the next write on Unix, where a
/// rename does not ask the file it replaces. Changed from replacing it
/// on every platform: see the Windows test below.
#[cfg(unix)]
#[test]
fn a_read_only_record_is_replaced_by_the_next_write_on_unix() {
    let dir = tempfile::tempdir().expect("dir");
    record(dir.path(), ORDER[0], Found::Unknown);
    if !made_read_only(&path_in(dir.path())) {
        return;
    }
    record(dir.path(), ORDER[0], Found::Unknown);
    assert_eq!(read(dir.path()).sources[ORDER[0].label()].unknown, 2);
}

/// On Windows a read-only record refuses the rename over it and is
/// left alone, read-only, as it was; the refusal is logged, and what
/// the write would have kept is lost as any write the record refuses
/// is. Changed from clearing the attribute first: prior art leaves a
/// read-only destination alone and reports the failure.
#[cfg(windows)]
#[test]
fn a_read_only_record_refuses_the_next_write_on_windows_and_is_left_alone() {
    let dir = tempfile::tempdir().expect("dir");
    record(dir.path(), ORDER[0], Found::Unknown);
    let path = path_in(dir.path());
    let before = std::fs::read(&path).expect("the record");
    if !made_read_only(&path) {
        return;
    }
    let lines = crate::default_log::lines(|| record(dir.path(), ORDER[0], Found::Unknown));
    assert_eq!(std::fs::read(&path).expect("left alone"), before);
    assert!(
        std::fs::metadata(&path)
            .expect("there")
            .permissions()
            .readonly(),
        "still read-only"
    );
    assert!(
        refused(&lines, "dub-self-check.json", true),
        "refused, and said so: {lines:?}"
    );
    assert!(
        !path.with_extension("json.tmp").exists(),
        "no temporary file left"
    );
}

/// A file that cannot be put in place leaves no temporary file beside
/// it: the copy of a record that did not parse holds its titles, and
/// once the record is deleted or written whole again nothing sets
/// anything aside to remove it. Here a
/// directory takes the `.bad` copy's place, so the rename fails.
#[test]
fn a_set_aside_that_cannot_be_put_in_place_leaves_no_temporary_copy() {
    let dir = tempfile::tempdir().expect("dir");
    let path = path_in(dir.path());
    std::fs::write(&path, b"{ not json").expect("seed");
    std::fs::create_dir(path.with_extension("json.bad")).expect("in the way");
    let _ = count_drawing(dir.path(), ORDER[0], || 0);
    assert!(
        !path.with_extension("json.bad.tmp").exists(),
        "the temporary copy is removed when it cannot be put in place"
    );
    assert_eq!(
        std::fs::read(&path).expect("still there"),
        b"{ not json",
        "the record stays until its copy is aside"
    );
}

/// A record that is a link to a read-only file elsewhere, in a synced
/// folder say, is written through the link, as every file the app keeps
/// is ([`crate::kept_file`]): the file it names is the one to keep
/// current. On Windows that file refuses the rename over it, as a
/// read-only record does: the write is refused, the link stays, and the
/// file keeps its contents and its read-only attribute.
/// Windows only; a process that may not make links checks nothing.
#[cfg(windows)]
#[test]
fn a_record_linked_to_a_read_only_file_refuses_the_write_and_keeps_the_link() {
    let dir = tempfile::tempdir().expect("dir");
    let elsewhere = tempfile::tempdir().expect("elsewhere");
    let target = elsewhere.path().join("kept.json");
    std::fs::write(&target, b"{}").expect("a file elsewhere");
    if !made_read_only(&target) {
        return;
    }
    if std::os::windows::fs::symlink_file(&target, path_in(dir.path())).is_err() {
        return;
    }
    record(dir.path(), ORDER[0], Found::Unknown);
    assert!(
        std::fs::symlink_metadata(path_in(dir.path()))
            .expect("the record")
            .file_type()
            .is_symlink(),
        "the link stays"
    );
    assert_eq!(std::fs::read(&target).expect("still there"), b"{}");
    assert!(
        std::fs::metadata(&target)
            .expect("still there")
            .permissions()
            .readonly(),
        "the file linked to keeps its read-only attribute"
    );
}
