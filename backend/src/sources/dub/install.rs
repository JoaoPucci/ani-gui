//! What the dub self-check keeps on this install (section 5.4):
//! `dub-self-check.json` in the app's state directory, beside the
//! watch history (`config::paths::state_dir`, which places it on Linux
//! and Windows alike).
//!
//! Per source whose dub is trusted: the install's offset for the
//! sampler ([`super::sample`]), drawn once at the first play counted;
//! how many files' first watched plays were counted and how many were
//! sampled; what the checks found, a hit with its date, show and
//! episode; since when the source is under the full check on this
//! install; and, while it is rechecked after a set-aside, how many of
//! the [`super::sample::RECHECK`] clean checks it needs have come back.
//!
//! **Why here, and not in the cache.** "Clear metadata cache" deletes
//! what the metadata cache holds of the services' answers, the dub
//! check's verdicts among them ([`crate::cache::clear`]); it leaves the
//! state directory alone, as it leaves the watch history. A hit is evidence
//! that the source served a sub as a dub on this install: forgetting
//! it with the cache would trust the source again, and play its fakes
//! unchecked, because the viewer cleared space. The counter and the
//! offset live beside it so that clearing the cache does not restart
//! the sampler either.
//!
//! **Reading it.** No file is an install that has counted nothing. A
//! file that cannot be read or parsed (logged) puts every source under
//! the full check ([`UNREADABLE_SINCE`]), since the hits it held cannot
//! be known. One that cannot be read is never written over: every write
//! is refused while it cannot. One that does not parse is copied aside
//! to `.bad` at the next play's read of the full-check mark, or the next
//! write, and replaced once a record is written that rechecks every
//! trusted source: each counted play is checked after it plays until
//! [`super::sample::RECHECK`] checks come back clean, and a hit among
//! them puts the source under the full check for good. Writes go
//! to a temporary file renamed over the record, so a write cut short
//! leaves the old record whole, and one that fails takes its temporary
//! file away again. A read-only record or copy is left alone where the
//! platform refuses the rename over it, Windows, and the write is
//! refused and logged ([`crate::whole_file`]); a count, a finding or a
//! set-aside the record refuses is handled as any refused write. One
//! process-wide lock holds each read and write together, so two plays
//! counted at once are both
//! kept. Everything a play or its check reads or writes of it runs on
//! the blocking pool, in the order asked ([`counted`], [`recorded`],
//! [`under_full_check_in_turn`]). Nothing in it leaves the machine.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::sources::SourceId;

/// The record's file name in the state directory.
pub const FILE_NAME: &str = "dub-self-check.json";

/// The whole record: one entry per source, by its label.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct Record {
    /// Each source's entry, by [`SourceId::label`].
    pub sources: BTreeMap<String, Watched>,
}

/// What the self-check keeps of one source on this install.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct Watched {
    /// The install's offset for the sampler, once drawn.
    pub offset: Option<u64>,
    /// First dub plays counted.
    pub seen: u64,
    /// Of those, the plays sampled.
    pub sampled: u64,
    /// Checks that found a dub.
    pub clean: u64,
    /// Checks that could not say.
    pub unknown: u64,
    /// Checks that found the sub served as a dub.
    pub hits: Vec<Hit>,
    /// Since when the source is under the full check on this install,
    /// in seconds since 1970-01-01: the first hit's moment.
    pub full_check_since: Option<u64>,
    /// While the source is rechecked after its record was set aside:
    /// the checks so far that came back clean, of the
    /// [`super::sample::RECHECK`] needed before it is sampled again.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub rechecking: Option<u64>,
}

/// A check that found the sub served as a dub.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct Hit {
    /// When, in seconds since 1970-01-01.
    pub at: u64,
    /// The show, by its Kitsu id.
    pub kitsu_id: String,
    /// The show's title as the play asked for it.
    pub title: String,
    /// The episode, as the app numbers it.
    pub episode: String,
}

/// What one sampled check found.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Found {
    /// A dub.
    Clean,
    /// Nothing either way: the check could not finish.
    Unknown,
    /// The sub, served as a dub.
    Hit(Hit),
}

impl Watched {
    /// Count one file's first watched play, drawing the offset with
    /// `draw` when none is drawn yet, and say whether the play is
    /// sampled: every one while the source is rechecked.
    pub fn counted(&mut self, draw: impl FnOnce() -> u64) -> bool {
        let offset = *self
            .offset
            .get_or_insert_with(|| draw() % super::sample::EVERY);
        let taken = self.rechecking.is_some() || super::sample::sampled(self.seen, offset);
        self.seen = self.seen.saturating_add(1);
        if taken {
            self.sampled = self.sampled.saturating_add(1);
        }
        taken
    }

    /// Keep what a sampled check found, a step of the recheck while one
    /// runs ([`super::sample::rechecked`]).
    pub fn found(&mut self, found: Found) {
        self.rechecking = super::sample::rechecked(self.rechecking, &found);
        match found {
            Found::Clean => self.clean = self.clean.saturating_add(1),
            Found::Unknown => self.unknown = self.unknown.saturating_add(1),
            Found::Hit(hit) => {
                self.full_check_since.get_or_insert(hit.at);
                self.hits.push(hit);
            }
        }
    }
}

/// The record's path in `state_dir`.
#[must_use]
pub fn path_in(state_dir: &Path) -> PathBuf {
    state_dir.join(FILE_NAME)
}

/// What [`under_full_check`] answers for every source while the record
/// cannot be read: under the full check, since a moment unknown. The
/// hits it held cannot be known, so no source's trust is taken on it.
/// Never written: the record that replaces one that did not parse
/// rechecks every trusted source instead ([`Watched::rechecking`]).
pub const UNREADABLE_SINCE: u64 = 0;

/// Since when `id` is under the full check on this install, if it is;
/// [`UNREADABLE_SINCE`] while the record cannot be read.
#[must_use]
pub fn under_full_check(state_dir: &Path, id: SourceId) -> Option<u64> {
    readable(state_dir).map_or(Some(UNREADABLE_SINCE), |record| since(&record, id))
}

/// Since when `record` has `id` under the full check, if it does.
fn since(record: &Record, id: SourceId) -> Option<u64> {
    record
        .sources
        .get(id.label())
        .and_then(|watched| watched.full_check_since)
}

/// Count a file's first watched play from `id` now, drawing the offset
/// with `draw`, and say whether it is sampled. A count that cannot be
/// kept samples nothing: a record that cannot be written would
/// otherwise count every play as the first.
#[must_use]
pub fn count_drawing(state_dir: &Path, id: SourceId, draw: impl FnOnce() -> u64) -> bool {
    count_kept_drawing(state_dir, id, draw) == Count::Kept(true)
}

/// What a count of a play came to.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Count {
    /// Counted: whether the sampler takes the play.
    Kept(bool),
    /// Refused: the source is under the full check, read in the same
    /// turn as the count, and none of its plays counts.
    UnderFullCheck,
    /// The record could not be read or written.
    NotKept,
}

/// [`count_drawing`], saying what the count came to.
#[must_use]
pub fn count_kept_drawing(state_dir: &Path, id: SourceId, draw: impl FnOnce() -> u64) -> Count {
    match changed(state_dir, id, |watched| {
        watched
            .full_check_since
            .is_none()
            .then(|| watched.counted(draw))
    }) {
        Some(Some(sampled)) => Count::Kept(sampled),
        Some(None) => Count::UnderFullCheck,
        None => Count::NotKept,
    }
}

/// [`under_full_check`], for a play: a record that does not parse is
/// set aside first, for one that says what is in force
/// ([`file::loaded`]), so that it is written again.
#[must_use]
pub fn under_full_check_setting_aside(state_dir: &Path, id: SourceId) -> Option<u64> {
    match readable(state_dir) {
        Ok(record) => since(&record, id),
        Err(Unreadable::Parse) => {
            changed_record(state_dir, |record| since(record, id)).unwrap_or(Some(UNREADABLE_SINCE))
        }
        Err(Unreadable::Io) => Some(UNREADABLE_SINCE),
    }
}

/// Keep what a sampled check of `id` found.
pub fn record(state_dir: &Path, id: SourceId, found: Found) {
    if changed(state_dir, id, |watched| watched.found(found)).is_none() {
        tracing::warn!(
            source = id.label(),
            "sources: what the dub self-check found was not kept"
        );
    }
}

/// One read and write of the record at a time in this process.
static WRITING: std::sync::Mutex<()> = std::sync::Mutex::new(());

/// `change` made to `id`'s entry in the record in `state_dir`, and the
/// record written back: what `change` answered, or `None` when the
/// record could not be read or written.
fn changed<T>(state_dir: &Path, id: SourceId, change: impl FnOnce(&mut Watched) -> T) -> Option<T> {
    changed_record(state_dir, |record| {
        change(record.sources.entry(id.label().to_string()).or_default())
    })
}

/// [`changed`], of the whole record.
fn changed_record<T>(state_dir: &Path, change: impl FnOnce(&mut Record) -> T) -> Option<T> {
    let _turn = WRITING
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    let path = path_in(state_dir);
    let mut record = match loaded(&path) {
        Ok(record) => record,
        Err(e) => {
            tracing::warn!(error = %e, "sources: the dub self-check's record was not changed");
            return None;
        }
    };
    let answer = change(&mut record);
    match save(&path, &record) {
        Ok(()) => Some(answer),
        Err(e) => {
            tracing::warn!(error = %e, "sources: the dub self-check's record not written");
            None
        }
    }
}

#[path = "install_file.rs"]
mod file;
use file::{loaded, readable, save, Unreadable};
pub use file::{read, shown};

#[path = "install_turn.rs"]
mod turn;
pub use turn::{
    counted, counted_drawing, counted_kept_drawing, recorded, under_full_check_in_turn,
};

#[cfg(test)]
#[path = "install_test.rs"]
mod tests;

#[cfg(test)]
#[path = "install_recheck_test.rs"]
mod recheck_tests;

#[cfg(test)]
#[path = "install_unreachable_test.rs"]
mod unreachable_tests;
