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
//! effort, because the file is already replaced when it runs.
//!
//! Each writer keeps the suffix it used before this module existed, so
//! a sidecar an earlier release left behind is the one the next write
//! finds.
//!
//! **A sidecar already there** is what a write that did not finish
//! left: the process ended between creating it and renaming it. It is
//! removed before the write, whatever its permissions, so a read-only
//! leftover (a profile copied from read-only media, restored from a
//! backup) cannot refuse every later write. Only a file or a link is
//! removed: a folder at that name is not something a write leaves, and
//! the write fails rather than delete it.
//!
//! **A write that fails** after its sidecar exists removes the sidecar,
//! and the file is as it was. The failure is logged once, here, with
//! the file's path, the step that failed and the operating system's
//! reason, and returned with the same kind and a message naming the
//! step and the path; each caller then does what it did before with a
//! failed write.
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

use std::collections::BTreeSet;
use std::io::{Error, Write as _};
use std::path::{Path, PathBuf};
use std::sync::{Condvar, Mutex, MutexGuard, PoisonError};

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

fn attempt(path: &Path, sidecar: &Path, bytes: &[u8]) -> Result<(), Failed> {
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|e| ("create the folder", e))?;
    }
    cleared(sidecar).map_err(|e| ("clear an unfinished write", e))?;
    let mut file = std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(sidecar)
        .map_err(|e| ("create the sidecar", e))?;
    let put = file
        .write_all(bytes)
        .map_err(|e| ("write", e))
        .and_then(|()| file.sync_all().map_err(|e| ("sync", e)))
        .and_then(|()| {
            drop(file);
            std::fs::rename(sidecar, path).map_err(|e| ("rename", e))
        });
    if put.is_err() {
        let _ = std::fs::remove_file(sidecar);
    }
    put?;
    folder_synced(path);
    Ok(())
}

/// Nothing at `sidecar` any more but what [`attempt`] creates. A file
/// or a link is removed (on Windows too when it is read-only: the
/// standard library's removal ignores the attribute); anything else
/// fails the write.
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

/// Windows has no folder handle to sync: the rename is the file
/// system's own journal entry.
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

/// The sidecars a write is in the middle of, in this process.
static BUSY: Mutex<BTreeSet<PathBuf>> = Mutex::new(BTreeSet::new());
/// Signalled whenever a write leaves [`BUSY`].
static FREED: Condvar = Condvar::new();

fn busy() -> MutexGuard<'static, BTreeSet<PathBuf>> {
    BUSY.lock().unwrap_or_else(PoisonError::into_inner)
}

/// One writer's turn at a sidecar, given back when dropped.
struct Turn(PathBuf);

impl Turn {
    fn take(sidecar: &Path) -> Self {
        let mut busy = busy();
        while busy.contains(sidecar) {
            busy = FREED.wait(busy).unwrap_or_else(PoisonError::into_inner);
        }
        busy.insert(sidecar.to_path_buf());
        Self(sidecar.to_path_buf())
    }
}

impl Drop for Turn {
    fn drop(&mut self) {
        busy().remove(&self.0);
        FREED.notify_all();
    }
}

#[cfg(test)]
#[path = "whole_file_test.rs"]
mod tests;
