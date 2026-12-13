//! The recheck after a set-aside: a record that did not parse leaves
//! every trusted source checked on each counted play until
//! [`RECHECK`] checks come back clean, then sampled again; a hit meanwhile
//! puts the source under the full check for good. On the maintainer's
//! answer: check, then trust again.

use super::tests::checking_every_trusted_source;
use super::*;
use crate::sources::dub::sample::RECHECK;
use crate::sources::registry::ORDER;

/// A record that does not parse, set aside by a play's read.
fn set_aside(dir: &Path) {
    std::fs::write(path_in(dir), b"{ not json").expect("broken");
    assert_eq!(under_full_check_setting_aside(dir, ORDER[0]), None);
}

fn rechecking(dir: &Path) -> Option<u64> {
    read(dir).sources[ORDER[0].label()].rechecking
}

/// One counted play, checked, and what the check found kept.
fn checked_play(dir: &Path, found: Found) {
    assert_eq!(
        count_kept_drawing(dir, ORDER[0], || 7),
        Count::Kept(true),
        "every counted play is checked while the source is rechecked"
    );
    record(dir, ORDER[0], found);
}

fn hit_at(at: u64) -> Hit {
    Hit {
        at,
        kitsu_id: "7".into(),
        title: "Show 7".into(),
        episode: "7".into(),
    }
}

#[test]
fn a_set_aside_rechecks_every_trusted_source_from_no_clean_check() {
    let dir = tempfile::tempdir().expect("dir");
    set_aside(dir.path());
    assert_eq!(read(dir.path()), checking_every_trusted_source());
    assert_eq!(
        under_full_check(dir.path(), ORDER[0]),
        None,
        "trusted in the play: checked after it"
    );
}

#[test]
fn twenty_clean_checks_end_the_recheck_and_sampling_resumes() {
    let dir = tempfile::tempdir().expect("dir");
    set_aside(dir.path());
    for clean in 0..RECHECK {
        assert_eq!(rechecking(dir.path()), Some(clean));
        checked_play(dir.path(), Found::Clean);
    }
    assert_eq!(rechecking(dir.path()), None, "trusted again");
    assert_eq!(under_full_check(dir.path(), ORDER[0]), None);
    // Offset 7, twenty plays counted: the sampler takes one play in the
    // next twenty, the fourteenth.
    let taken: Vec<bool> = (0..20)
        .map(|_| count_drawing(dir.path(), ORDER[0], || panic!("drawn once")))
        .collect();
    assert_eq!(taken.iter().filter(|t| **t).count(), 1);
    assert!(taken[13]);
}

#[test]
fn a_hit_at_the_seventh_check_puts_the_source_under_the_full_check_for_good() {
    let dir = tempfile::tempdir().expect("dir");
    set_aside(dir.path());
    for _ in 0..6 {
        checked_play(dir.path(), Found::Clean);
    }
    checked_play(dir.path(), Found::Hit(hit_at(1_765_000_000)));
    assert_eq!(rechecking(dir.path()), None, "the recheck is over");
    assert_eq!(under_full_check(dir.path(), ORDER[0]), Some(1_765_000_000));
    for _ in 0..RECHECK + 1 {
        assert_eq!(
            count_kept_drawing(dir.path(), ORDER[0], || 7),
            Count::UnderFullCheck,
            "for good: no play is counted again"
        );
    }
}

#[test]
fn the_recheck_outlives_the_launch() {
    // Kept in the file, not in the process: a new launch reads only the
    // file, here copied to a state directory no run has used.
    let first = tempfile::tempdir().expect("first launch");
    set_aside(first.path());
    for _ in 0..5 {
        checked_play(first.path(), Found::Clean);
    }
    let next = tempfile::tempdir().expect("next launch");
    std::fs::copy(path_in(first.path()), path_in(next.path())).expect("the file");
    assert_eq!(rechecking(next.path()), Some(5));
    for _ in 5..RECHECK - 1 {
        checked_play(next.path(), Found::Clean);
    }
    assert_eq!(rechecking(next.path()), Some(RECHECK - 1));
    checked_play(next.path(), Found::Clean);
    assert_eq!(rechecking(next.path()), None);
}

#[test]
fn a_second_set_aside_midway_starts_the_twenty_over() {
    let dir = tempfile::tempdir().expect("dir");
    set_aside(dir.path());
    for _ in 0..5 {
        checked_play(dir.path(), Found::Clean);
    }
    set_aside(dir.path());
    assert_eq!(rechecking(dir.path()), Some(0));
    for _ in 0..RECHECK - 1 {
        checked_play(dir.path(), Found::Clean);
    }
    assert_eq!(rechecking(dir.path()), Some(RECHECK - 1));
    checked_play(dir.path(), Found::Clean);
    assert_eq!(rechecking(dir.path()), None);
}

#[test]
fn a_check_that_could_not_say_does_not_count_toward_the_twenty() {
    let dir = tempfile::tempdir().expect("dir");
    set_aside(dir.path());
    checked_play(dir.path(), Found::Clean);
    checked_play(dir.path(), Found::Unknown);
    assert_eq!(rechecking(dir.path()), Some(1), "not shown clean");
    assert_eq!(read(dir.path()).sources[ORDER[0].label()].unknown, 1);
}

#[test]
fn a_source_never_set_aside_is_not_rechecked() {
    let dir = tempfile::tempdir().expect("dir");
    record(dir.path(), ORDER[0], Found::Clean);
    assert_eq!(rechecking(dir.path()), None);
    let record_file = std::fs::read_to_string(path_in(dir.path())).expect("the file");
    assert!(
        !record_file.contains("rechecking"),
        "no recheck written where none runs"
    );
}
