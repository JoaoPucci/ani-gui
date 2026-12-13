//! The record's file: read, read to be changed, and written whole.
//! Split from `install.rs` for the per-file complexity bar.

use std::path::Path;

use super::{path_in, Record, UNREADABLE_SINCE};

/// The record in `state_dir`, for Diagnostics: an install's that
/// counted nothing when there is none, or none can be read.
#[must_use]
pub fn read(state_dir: &Path) -> Record {
    readable(state_dir).unwrap_or_default()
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
    if let Err(why) = found {
        tracing::warn!(
            ?why,
            "sources: the dub self-check's record could not be read"
        );
    }
    found
}

/// The bytes of the file at `path`, `None` when there is none.
fn bytes_at(path: &Path) -> std::io::Result<Option<Vec<u8>>> {
    match std::fs::read(path) {
        Ok(bytes) => Ok(Some(bytes)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e),
    }
}

/// The record at `path`, to be changed: none yet is an empty one. A
/// record that does not parse is copied aside, to `.bad` beside it, and
/// one that keeps every trusted source under the full check starts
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
    // record's mode, and put in place as the record is ([`replaced`]),
    // so a read-only `.bad` left before does not refuse it.
    tracing::warn!("sources: the dub self-check's record did not parse, and is kept aside");
    replaced(&path.with_extension("json.bad"), &bytes)?;
    Ok(checking_every_trusted_source())
}

/// The record started in place of one that did not parse: the hits it
/// held cannot be known, so every source whose dub is trusted is under
/// the full check, since a moment unknown ([`UNREADABLE_SINCE`]).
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
            .full_check_since = Some(UNREADABLE_SINCE);
    }
    record
}

/// Write `record` to `path` ([`replaced`]).
pub(super) fn save(path: &Path, record: &Record) -> std::io::Result<()> {
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir)?;
    }
    let bytes = serde_json::to_vec_pretty(record).map_err(std::io::Error::other)?;
    replaced(path, &bytes)
}

/// Put `bytes` at `path` whole: written to a temporary file beside it,
/// synced to disk, then renamed over it. Neither a temporary file a
/// write cut short left behind, nor `path` itself, refuses it for being
/// read-only.
fn replaced(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    let mut tmp = path.as_os_str().to_owned();
    tmp.push(".tmp");
    let tmp = std::path::PathBuf::from(tmp);
    writable(&tmp)?;
    match std::fs::remove_file(&tmp) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => return Err(e),
        _ => {}
    }
    let mut file = std::fs::File::create(&tmp)?;
    std::io::Write::write_all(&mut file, bytes)?;
    // On disk before the rename, so a power cut leaves either file
    // whole, not an empty one.
    file.sync_all()?;
    drop(file);
    writable(path)?;
    std::fs::rename(&tmp, path)
}

/// Clear the read-only attribute of `path`, if there is one: Windows
/// refuses to remove a read-only file or rename over one. Unix asks only
/// the directory for either, and a file's mode is left as it is.
#[cfg(windows)]
#[allow(
    clippy::permissions_set_readonly_false,
    reason = "Windows only, where it clears the read-only attribute and nothing else"
)]
fn writable(path: &Path) -> std::io::Result<()> {
    match std::fs::metadata(path) {
        Ok(meta) if meta.permissions().readonly() => {
            let mut permissions = meta.permissions();
            permissions.set_readonly(false);
            std::fs::set_permissions(path, permissions)
        }
        _ => Ok(()),
    }
}

/// See the Windows one: nothing to do on Unix.
#[cfg(not(windows))]
#[allow(
    clippy::unnecessary_wraps,
    reason = "the same shape as the Windows one, which can fail"
)]
const fn writable(_path: &Path) -> std::io::Result<()> {
    Ok(())
}
