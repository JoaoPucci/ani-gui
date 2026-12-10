//! What the dub self-check keeps on this install (section 5.4):
//! `dub-self-check.json` in the app's state directory, beside the
//! watch history (`config::paths::state_dir`, which places it on Linux
//! and Windows alike).
//!
//! Per source whose dub is trusted: the install's offset for the
//! sampler ([`super::sample`]), drawn once at the first play counted;
//! how many files' first watched plays were counted and how many were
//! sampled; what the checks found, a hit with its date, show and
//! episode; and since when the source is under the full check on this
//! install.
//!
//! **Why here, and not in the cache.** "Clear cache" deletes every row
//! of the metadata cache and every cached image; it leaves the state
//! directory alone, as it leaves the watch history. A hit is evidence
//! that the source served a sub as a dub on this install: forgetting
//! it with the cache would trust the source again, and play its fakes
//! unchecked, because the viewer cleared space. The counter and the
//! offset live beside it so that clearing the cache does not restart
//! the sampler either.
//!
//! **Reading it.** No file is an install that has counted nothing. A
//! file that cannot be read or parsed (logged) puts every source under
//! the full check while it lasts ([`UNREADABLE_SINCE`]), since the hits
//! it held cannot be known, and is never written over: one that does
//! not parse is moved aside to `.bad` by the next write, which starts
//! an empty record; one that cannot be read refuses every write. Writes
//! go to a temporary file renamed over the record, so a write cut short
//! leaves the old record whole, and one process-wide lock holds each
//! read and write together, so two plays counted at once are both
//! kept. The play's own path never writes it:
//! a play is counted, and what its check found kept, from the check's
//! task, on the blocking pool and in the order asked ([`counted`],
//! [`recorded`]). Nothing in it leaves the machine.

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
    /// sampled.
    pub fn counted(&mut self, draw: impl FnOnce() -> u64) -> bool {
        let offset = *self
            .offset
            .get_or_insert_with(|| draw() % super::sample::EVERY);
        let taken = super::sample::sampled(self.seen, offset);
        self.seen = self.seen.saturating_add(1);
        if taken {
            self.sampled = self.sampled.saturating_add(1);
        }
        taken
    }

    /// Keep what a sampled check found.
    pub fn found(&mut self, found: Found) {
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
pub const UNREADABLE_SINCE: u64 = 0;

/// Since when `id` is under the full check on this install, if it is;
/// [`UNREADABLE_SINCE`] while the record cannot be read.
#[must_use]
pub fn under_full_check(state_dir: &Path, id: SourceId) -> Option<u64> {
    readable(state_dir).map_or(Some(UNREADABLE_SINCE), |record| {
        record
            .sources
            .get(id.label())
            .and_then(|watched| watched.full_check_since)
    })
}

/// Count a file's first watched play from `id` now, drawing the offset
/// with `draw`, and say whether it is sampled. A count that cannot be
/// kept samples nothing: a record that cannot be written would
/// otherwise count every play as the first.
#[must_use]
pub fn count_drawing(state_dir: &Path, id: SourceId, draw: impl FnOnce() -> u64) -> bool {
    count_kept_drawing(state_dir, id, draw).unwrap_or(false)
}

/// [`count_drawing`], `None` when the count could not be kept.
#[must_use]
pub fn count_kept_drawing(
    state_dir: &Path,
    id: SourceId,
    draw: impl FnOnce() -> u64,
) -> Option<bool> {
    changed(state_dir, id, |watched| watched.counted(draw))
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
    let _turn = WRITING
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    let path = path_in(state_dir);
    let mut record = match loaded(&path) {
        Ok(record) => record,
        Err(e) => {
            tracing::warn!(error = %e, "sources: the dub self-check's record could not be read");
            return None;
        }
    };
    let answer = change(record.sources.entry(id.label().to_string()).or_default());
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
pub use file::read;
use file::{loaded, readable, save};

#[path = "install_turn.rs"]
mod turn;
pub use turn::{
    counted, counted_drawing, counted_kept_drawing, recorded, under_full_check_in_turn,
};

#[cfg(test)]
#[path = "install_test.rs"]
mod tests;
