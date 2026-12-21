//! The install's onboarding record: `onboarding.json` in the app's
//! state directory, beside the watch history
//! (`config::paths::state_dir`, which places it on Linux and Windows
//! alike).
//!
//! It holds which tips were seen, the release a first-ever install
//! started on, whether that install's baseline is still to be taken,
//! and the release of the first read of the tips with each tip's flag
//! on.
//! Nothing in it leaves the machine, and nothing records whether a
//! tip was read: only that it was closed.
//!
//! **First-ever installs.** 0.19.0 is the first release with this
//! record, so every install that ran an earlier one has none either,
//! and "no record" cannot mean "new install". The launch decides that
//! from the profile, before anything writes it ([`profile_existed`]):
//! a watch history, a metadata cache or a settings file means the app
//! ran here before, one that is there and cannot be reached included. [`boot`] then writes the record at once, so the
//! answer outlives a launch that ends before any tip is asked for. A
//! profile whose cache was deleted, with no history and no settings
//! ever saved, reads as new: nothing else it leaves tells the two apart,
//! and the cost is tips not shown.
//!
//! **Reading it.** No file reads as an update's empty record, and so
//! does a file that is not a record: a corrupt one must not turn an
//! existing user into a new one, and the next write replaces it. A file
//! that is there and cannot be read is neither: which tips it holds as
//! seen is not known, so while it stays that way no tip is offered and
//! nothing is written over it ([`Loaded::OutOfReach`]). Writes go to a temporary file renamed over the record, so a
//! write cut short leaves the old record whole.

use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use super::release::Release;

/// The record's file name in the state directory.
pub const FILE_NAME: &str = "onboarding.json";

/// What the record holds.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct Record {
    /// The release a first-ever install's first launch ran; `None` for
    /// a profile an earlier release had already used.
    pub installed_in: Option<Release>,
    /// A first-ever install whose baseline (every tip offered then,
    /// marked seen) is still to be taken: on the first read of the
    /// tips, under that launch's flags.
    pub baseline_pending: bool,
    /// The tips seen, by id.
    pub seen: BTreeSet<String>,
    /// Per flag a tip names, the release of the first read of the tips
    /// with it on.
    pub flag_on_since: BTreeMap<String, Release>,
}

impl Record {
    /// The record a launch writes when there is none: a first-ever
    /// install's, started on `current`, or an update's.
    #[must_use]
    pub fn new_install(first_ever: bool, current: Release) -> Self {
        Self {
            installed_in: first_ever.then_some(current),
            baseline_pending: first_ever,
            ..Self::default()
        }
    }

    /// The release of the first read of the tips with `flag` on, if any.
    #[must_use]
    pub fn flag_on_since(&self, flag: &str) -> Option<Release> {
        self.flag_on_since.get(flag).copied()
    }
}

/// What reading the record found.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Loaded {
    /// No file.
    Absent,
    /// A file that was read and is not a record.
    Unreadable,
    /// A file that is there, or may be, and could not be read
    /// ([`crate::kept_file`]). Nothing may be written in its place.
    OutOfReach,
    /// The record.
    Record(Record),
}

impl Loaded {
    /// The record to work from: an update's empty record when there is
    /// none to read. A caller that writes what it makes of it, or
    /// offers tips by it, takes [`Self::OutOfReach`] first.
    #[must_use]
    pub fn or_empty(self) -> Record {
        match self {
            Self::Record(r) => r,
            Self::Absent | Self::Unreadable | Self::OutOfReach => Record::default(),
        }
    }
}

/// The record's path in `state_dir`.
#[must_use]
pub fn path_in(state_dir: &Path) -> PathBuf {
    state_dir.join(FILE_NAME)
}

/// Read the record at `path`.
#[must_use]
pub fn load(path: &Path) -> Loaded {
    match crate::kept_file::read(path) {
        Ok(Some(bytes)) => {
            serde_json::from_slice(&bytes).map_or(Loaded::Unreadable, Loaded::Record)
        }
        Ok(None) => Loaded::Absent,
        Err(_) => Loaded::OutOfReach,
    }
}

/// Write `record` to `path`, or to the file a link there ends at: to
/// `onboarding.json.tmp` beside it, synced to disk, then renamed over it
/// ([`crate::kept_file::replace`]).
///
/// # Errors
/// The I/O error that stopped the write.
pub fn save(path: &Path, record: &Record) -> std::io::Result<()> {
    let bytes = serde_json::to_vec_pretty(record).map_err(std::io::Error::other)?;
    crate::kept_file::replace(path, ".tmp", &bytes)
}

/// Whether the app ran in this profile before: any of `files` (the
/// watch history, the metadata cache, the settings file) is there, or
/// is not known to be missing: a file behind a link that leads nowhere,
/// or in a folder that may not be opened, is one the app wrote or the
/// user put there. Asked before the launch creates any of them.
#[must_use]
pub fn profile_existed(files: &[&Path]) -> bool {
    files
        .iter()
        .any(|f| !crate::kept_file::missing(f).unwrap_or(false))
}

/// At launch, before anything writes the profile: when there is no
/// record (none at all, not one that cannot be read), write the one this
/// install starts with. A failure is logged and the launch goes on;
/// the record is then an update's, as for any missing file.
pub fn boot(state_dir: &Path, profile_existed: bool, current: Release) {
    let path = path_in(state_dir);
    if load(&path) != Loaded::Absent {
        return;
    }
    let record = Record::new_install(!profile_existed, current);
    if let Err(e) = save(&path, &record) {
        tracing::warn!(
            error = %e,
            "could not write the onboarding record"
        );
    }
}

#[cfg(test)]
#[path = "state_test.rs"]
mod tests;
