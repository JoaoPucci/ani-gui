//! Replacing a file whole: the one way the backend saves a file it
//! keeps (the watch history, the settings, the onboarding record, the
//! numbering offsets, the flags cache and overrides, cached images).
//!
//! The bytes go to a sidecar beside the file, `<name><suffix>`, in the
//! same folder so the rename never crosses a volume. The sidecar is
//! synced to disk and then renamed over the file, so a crash or a power
//! cut at any point leaves either the old file or the new one, never a
//! torn one. On Unix the folder is synced after the rename as well, so
//! the rename itself survives a power cut; that last step is best
//! effort, because the file is already replaced when it runs. On
//! Windows the rename is atomic but not forced to disk: the standard
//! library offers no write-through rename and this crate forbids the
//! unsafe call that would, so a power cut right after a write can bring
//! back the old file, still whole.
//!
//! Each writer keeps the suffix it used before this module existed, so
//! a sidecar an earlier release left behind is the one the next write
//! finds.
//!
//! **A sidecar already there** is what a write that did not finish
//! left: the process ended between creating it and renaming it. It is
//! removed before the write, so a read-only leftover (a profile copied
//! from read-only media, restored from a backup) cannot refuse every
//! later write. On Unix removal asks only the folder. On Windows the
//! standard library removes a read-only file through POSIX deletion,
//! which NTFS offers from Windows 10 1809; on a file system without it
//! (FAT, exFAT) a read-only leftover still fails the write, visibly. Only a file or a link is
//! removed: a folder at that name is not something a write leaves, and
//! the write fails rather than delete it.
//!
//! **A write that fails** after its sidecar exists removes the sidecar,
//! and the file is as it was. The failure is logged here, with the
//! file's path, the step that failed, the operating system's reason and
//! whether the file being replaced is read-only, and returned with the
//! same kind and a message naming the step and the path; each caller
//! then does what it did before with a failed write, including any line
//! of its own it logs.
//!
//! **A read-only file** is not made writable. Windows refuses a rename
//! over a file with the read-only attribute, and the attribute is the
//! user's, or a restore's, so the write fails there, the file and its
//! attribute stay, and the log line carries `read_only=true`. Unix asks
//! the folder, not the file, whether a rename may replace it, so a
//! read-only file there is replaced as it always was. This follows the
//! prior art: Chromium's `ImportantFileWriter` and `base::ReplaceFile`,
//! VS Code's disk file system provider (which makes a file writable only
//! when the user picks "Overwrite"), and the `atomicwrites` and
//! `tempfile` crates all leave the destination's attribute alone and
//! report the failure.
//!
//! **Writers of one file in this process take turns**, so one write's
//! cleanup never removes the sidecar another is in the middle of.

use std::io::{Error, Write as _};
use std::path::{Path, PathBuf};

/// Put `bytes` at `path` whole, through the sidecar `<path><suffix>`;
/// see the module documentation for what each failure leaves.
///
/// # Errors
/// The I/O error that stopped the write, with the step and the path in
/// its message and the operating system's kind.
pub fn replace(path: &Path, suffix: &str, bytes: &[u8]) -> std::io::Result<()> {
    let sidecar = sidecar(path, suffix);
    let _turn = Turn::take(&sidecar);
    attempt(path, &sidecar, bytes).map_err(|(step, error)| reported(path, step, &error))
}

/// [`replace`], off the async runtime's threads.
///
/// # Errors
/// As [`replace`].
pub async fn replace_async(
    path: PathBuf,
    suffix: &'static str,
    bytes: Vec<u8>,
) -> std::io::Result<()> {
    tokio::task::spawn_blocking(move || replace(&path, suffix, &bytes))
        .await
        .unwrap_or_else(|joined| Err(Error::other(joined)))
}

/// The sidecar beside `path`: its whole name with `suffix` after it.
fn sidecar(path: &Path, suffix: &str) -> PathBuf {
    let mut name = path.as_os_str().to_owned();
    name.push(suffix);
    PathBuf::from(name)
}

/// What failed, and why.
type Failed = (&'static str, Error);

/// The failure of `step`, for `map_err`.
fn at(step: &'static str) -> impl FnOnce(Error) -> Failed {
    move |error| (step, error)
}

fn attempt(path: &Path, sidecar: &Path, bytes: &[u8]) -> Result<(), Failed> {
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(at("create the folder"))?;
    }
    cleared(sidecar).map_err(at("clear an unfinished write"))?;
    let file = std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(sidecar)
        .map_err(at("create the sidecar"))?;
    let put = put_in_place(file, bytes, sidecar, path);
    if put.is_err() {
        let _ = std::fs::remove_file(sidecar);
    }
    put?;
    folder_synced(path);
    Ok(())
}

/// `bytes` written to the sidecar `file`, synced, and the sidecar
/// renamed over `path`.
fn put_in_place(
    mut file: std::fs::File,
    bytes: &[u8],
    sidecar: &Path,
    path: &Path,
) -> Result<(), Failed> {
    file.write_all(bytes).map_err(at("write"))?;
    file.sync_all().map_err(at("sync"))?;
    drop(file);
    std::fs::rename(sidecar, path).map_err(at("rename"))
}

/// Nothing at `sidecar` any more but what [`attempt`] creates. A file
/// or a link is removed (on Windows too when it is read-only, where
/// the file system offers POSIX deletion: see the module
/// documentation); anything else fails the write.
fn cleared(sidecar: &Path) -> std::io::Result<()> {
    match std::fs::remove_file(sidecar) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e),
        _ => Ok(()),
    }
}

/// The rename made durable: the folder that holds `path`, synced.
#[cfg(unix)]
fn folder_synced(path: &Path) {
    let dir = path
        .parent()
        .filter(|d| !d.as_os_str().is_empty())
        .unwrap_or(Path::new("."));
    if let Ok(folder) = std::fs::File::open(dir) {
        let _ = folder.sync_all();
    }
}

/// Windows: nothing the standard library offers syncs a rename; see
/// the module documentation.
#[cfg(not(unix))]
const fn folder_synced(_path: &Path) {}

/// Log the failure with the path, the step and the reason, and return
/// it with the same kind.
fn reported(path: &Path, step: &'static str, error: &Error) -> Error {
    let read_only = std::fs::symlink_metadata(path).is_ok_and(|m| m.permissions().readonly());
    tracing::warn!(
        path = %path.display(),
        step = %step,
        read_only,
        error = %error,
        "could not replace the file"
    );
    Error::new(
        error.kind(),
        format!("{step} for {}: {error}", path.display()),
    )
}

#[path = "whole_file_turn.rs"]
mod turn;
use turn::Turn;

#[cfg(test)]
#[path = "whole_file_test.rs"]
mod tests;
