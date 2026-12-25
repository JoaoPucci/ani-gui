//! The record's file: read, read to be changed, and written whole.
//! Split from `install.rs` for the per-file complexity bar.

use std::path::Path;

use super::{path_in, Record};
use replace::replaced;

/// The record in `state_dir`, for Diagnostics: an install's that
/// counted nothing when there is none, or none can be read.
#[must_use]
pub fn read(state_dir: &Path) -> Record {
    readable(state_dir).unwrap_or_default()
}

/// The record in `state_dir` as Diagnostics shows it: an install's
/// that counted nothing when there is none; `None` when there is one
/// that cannot be read or parsed, which is shown as such and never as
/// empty. Reading it changes nothing.
#[must_use]
pub fn shown(state_dir: &Path) -> Option<Record> {
    readable(state_dir).ok()
}

/// Why the record could not be had.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Unreadable {
    /// The file is there and was read, and does not parse: a write sets
    /// it aside ([`loaded`]).
    Parse,
    /// The file could not be read: nothing writes over it.
    Io,
}

/// The record in `state_dir`, an install's that counted nothing when
/// there is none; why not when there is one that cannot be read or
/// parsed (logged), whose hits cannot be known.
pub(super) fn readable(state_dir: &Path) -> Result<Record, Unreadable> {
    let found = match bytes_at(&path_in(state_dir)) {
        Ok(None) => return Ok(Record::default()),
        Ok(Some(bytes)) => serde_json::from_slice(&bytes).map_err(|_| Unreadable::Parse),
        Err(_) => Err(Unreadable::Io),
    };
    match found {
        Err(Unreadable::Parse) => {
            tracing::warn!("sources: the dub self-check's record did not parse");
        }
        Err(Unreadable::Io) => {
            tracing::warn!("sources: the dub self-check's record could not be read");
        }
        Ok(_) => {}
    }
    found
}

/// The bytes of the file at `path`, `None` when it was never written.
/// A record behind a link that leads nowhere, a drive not mounted, is
/// out of reach, not missing ([`crate::kept_file::read`]).
fn bytes_at(path: &Path) -> std::io::Result<Option<Vec<u8>>> {
    crate::kept_file::read(path)
}

/// The record at `path`, to be changed: none yet is an empty one. A
/// record that does not parse is copied aside, to `.bad` beside it (beside
/// the file a link there ends at, where the record is written), and
/// one that rechecks every trusted source starts
/// ([`checking_every_trusted_source`]); a file that cannot be read is
/// an error, so that nothing writes over what it could not read.
pub(super) fn loaded(path: &Path) -> std::io::Result<Record> {
    let Some(bytes) = bytes_at(path)? else {
        return Ok(Record::default());
    };
    if let Ok(record) = serde_json::from_slice(&bytes) {
        return Ok(record);
    }
    // Kept aside, not moved: the record stays in place until its
    // replacement is on disk ([`save`]), so a write that fails leaves no
    // moment with no record, every source trusted again. Written from
    // the bytes read, not with `fs::copy`, so the copy does not take the
    // record's mode, and put in place as the record is ([`replaced`]).
    // A read-only `.bad` left before refuses it on Windows: the
    // set-aside is refused and logged, and the record stays as it was.
    if let Err(e) =
        crate::kept_file_link::written_at(path).and_then(|at| replaced(&aside(&at), &bytes))
    {
        tracing::warn!(
            error = %e,
            "sources: the dub self-check's record did not parse, and could not be set aside"
        );
        return Err(e);
    }
    tracing::warn!("sources: the dub self-check's record did not parse, and is kept aside");
    Ok(checking_every_trusted_source())
}

/// Where the record at `at` is set aside: `.bad` added to its name.
fn aside(at: &Path) -> std::path::PathBuf {
    let mut name = at.file_name().unwrap_or_default().to_os_string();
    name.push(".bad");
    at.with_file_name(name)
}

/// The record started in place of one that did not parse: the hits it
/// held cannot be known, so every source whose dub is trusted is
/// rechecked, each counted play checked, from no clean check yet
/// ([`super::Watched::rechecking`]).
fn checking_every_trusted_source() -> Record {
    let mut record = Record::default();
    for id in crate::sources::registry::ORDER
        .iter()
        .filter(|id| id.descriptor().trusts.dub_same_as_sub.is_trusted())
    {
        record
            .sources
            .entry(id.label().to_string())
            .or_default()
            .rechecking = Some(0);
    }
    record
}

/// Write `record` to `path`, or to the file a link there ends at, as
/// every file the app keeps is written ([`crate::kept_file::replace`]):
/// a record kept elsewhere, in a synced folder say, stays the one kept,
/// and the link stays ([`replaced`]).
pub(super) fn save(path: &Path, record: &Record) -> std::io::Result<()> {
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir)?;
    }
    let bytes = serde_json::to_vec_pretty(record).map_err(std::io::Error::other)?;
    replaced(&crate::kept_file_link::written_at(path)?, &bytes)
}

#[path = "install_replace.rs"]
mod replace;
