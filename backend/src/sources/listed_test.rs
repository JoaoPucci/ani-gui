//! The Settings list's rows and the write's refusal, over the sources
//! by their place in the order: this file names none.

use super::*;
use crate::sources::registry::settings::servers_listed;

fn labels(ids: &[SourceId]) -> Vec<String> {
    ids.iter().map(|id| id.label().to_string()).collect()
}

fn every(_: SourceId) -> bool {
    true
}

/// The source whose own list points at other sources' servers, and
/// the first of those.
fn lister_and_listed() -> (SourceId, SourceId) {
    let lister = *ORDER
        .iter()
        .find(|id| !servers_listed(**id).is_empty())
        .expect("a source whose list points at others' servers");
    (lister, servers_listed(lister)[0])
}

#[test]
fn with_nothing_switched_off_every_row_is_on_and_none_is_locked() {
    let rows = listed(&[], every);
    assert_eq!(rows.iter().map(|r| r.id).collect::<Vec<_>>(), ORDER);
    for row in &rows {
        assert!(row.on, "{:?}", row.id);
        assert!(!row.locked, "{:?}", row.id);
        assert!(row.usable_here, "{:?}", row.id);
        assert!(row.still_served_by.is_empty(), "{:?}", row.id);
    }
}

#[test]
fn the_last_source_on_is_locked() {
    let off = labels(&ORDER[..ORDER.len() - 1]);
    let rows = listed(&off, every);
    let last = rows.last().expect("rows");
    assert!(last.on && last.locked);
    for row in &rows[..rows.len() - 1] {
        assert!(!row.on && !row.locked, "{:?}", row.id);
    }
}

#[test]
fn a_file_with_every_source_off_keeps_the_first_on_and_locked() {
    let rows = listed(&labels(ORDER), every);
    assert!(rows[0].on && rows[0].locked);
    assert!(rows[1..].iter().all(|r| !r.on && !r.locked));
}

#[test]
fn a_source_this_build_cannot_build_is_shown_as_such_and_never_locked() {
    let first = ORDER[0];
    let rows = listed(&labels(&ORDER[1..]), |id| id != first);
    // The file leaves the first on, and this build cannot build it:
    // the first it can build is kept on, and is the one locked.
    assert!(rows[0].on && !rows[0].usable_here && !rows[0].locked);
    assert!(rows[1].on && rows[1].usable_here && rows[1].locked);
    assert!(rows[2..].iter().all(|r| !r.on && !r.locked));
}

#[test]
fn a_file_with_every_source_off_keeps_the_first_this_build_can_build_on() {
    let first = ORDER[0];
    let rows = listed(&labels(ORDER), |id| id != first);
    // The file switches the first off, and this build cannot build it
    // anyway: it is shown off, and the first it can build is the one
    // kept on.
    assert!(!rows[0].on && !rows[0].locked);
    assert!(rows[1].on && rows[1].locked);
    assert!(rows[2..].iter().all(|r| !r.on && !r.locked));
}

#[test]
fn a_switched_off_source_names_who_still_plays_from_its_servers() {
    let (lister, served) = lister_and_listed();
    let rows = listed(&labels(&[served]), every);
    let row = rows.iter().find(|r| r.id == served).expect("row");
    assert_eq!(row.still_served_by, [lister]);
    // Nobody switched on points at its servers once the lister is off
    // too.
    let rows = listed(&labels(&[served, lister]), every);
    let row = rows.iter().find(|r| r.id == served).expect("row");
    assert!(row.still_served_by.is_empty());
}

#[test]
fn a_source_switched_on_names_nobody() {
    let (_, served) = lister_and_listed();
    let rows = listed(&[], every);
    let row = rows.iter().find(|r| r.id == served).expect("row");
    assert!(row.still_served_by.is_empty());
}

#[test]
fn a_write_that_switches_the_last_source_off_is_refused() {
    let all_but_last = labels(&ORDER[..ORDER.len() - 1]);
    assert!(refused(&all_but_last, &labels(ORDER), every));
    // Switching one off with others left on is not.
    assert!(!refused(&[], &labels(&ORDER[..1]), every));
}

#[test]
fn a_write_that_leaves_the_list_as_it_was_is_never_refused() {
    let all = labels(ORDER);
    assert!(!refused(&all, &all, every));
    // Written in another order, it switches off the same sources.
    let reversed: Vec<String> = all.iter().rev().cloned().collect();
    assert!(!refused(&all, &reversed, every));
}

#[test]
fn a_write_is_judged_by_the_sources_this_build_can_build() {
    let last = ORDER[ORDER.len() - 1];
    // Only the last can be built: switching it off leaves nobody,
    // however many the file leaves on.
    assert!(refused(&[], &labels(&[last]), |id| id == last));
    assert!(!refused(&[], &labels(&[last]), every));
}

#[test]
fn names_this_build_does_not_know_change_nothing() {
    let unknown = vec!["a-later-source".to_string()];
    let all = labels(ORDER);
    let mut all_and_unknown = all.clone();
    all_and_unknown.push(unknown[0].clone());
    assert!(!refused(&all, &all_and_unknown, every));
    assert!(!refused(&[], &unknown, every));
}

#[test]
fn on_a_build_that_can_build_nobody_no_write_is_refused() {
    // There is no source to keep on, so nothing for a refusal to keep.
    assert!(!refused(&[], &labels(ORDER), |_| false));
}
