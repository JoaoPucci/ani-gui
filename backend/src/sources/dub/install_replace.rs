//! Putting a file of the record's in place whole: split from
//! `install_file.rs` for the per-file complexity bar.
//!
//! A read-only file in the way is left alone, as Chromium's file
//! writer, VS Code and the `atomicwrites` and `tempfile` crates leave
//! one: on Windows it refuses the rename over it, and the write is
//! refused and logged; on Unix a rename does not ask the file it
//! replaces. A temporary file left behind is removed whatever its
//! attribute, since std's removal does not ask it either.

use std::path::Path;

/// Put `bytes` at `path` whole: written to a temporary file beside it,
/// synced to disk, then renamed over it. A temporary file a write cut
/// short left behind is removed first, and one that cannot be put in
/// place is removed again. A write refused is logged with the step,
/// the file it acted on and whether that file is read-only, and the
/// reason.
pub(super) fn replaced(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    let mut tmp = path.as_os_str().to_owned();
    tmp.push(".tmp");
    let tmp = std::path::PathBuf::from(tmp);
    // Each step names the file it acted on, and whether it was
    // read-only, read before the temporary file is cleaned up.
    let refused = |step: &'static str, file: &Path, error| {
        (step, file.display().to_string(), read_only(file), error)
    };
    let put = stale_removed(&tmp)
        .map_err(|e| refused("remove a stale temporary file", &tmp, e))
        .and_then(|()| {
            let put = written(&tmp, bytes)
                .map_err(|e| refused("write", &tmp, e))
                .and_then(|()| std::fs::rename(&tmp, path).map_err(|e| refused("rename", path, e)));
            if put.is_err() {
                let _ = std::fs::remove_file(&tmp);
            }
            put
        });
    put.map_err(|(step, file, read_only, error)| {
        tracing::warn!(
            path = %file,
            step = %step,
            read_only,
            error = %error,
            "sources: a dub self-check file was not put in place"
        );
        error
    })
}

/// A temporary file at `tmp` left by a write cut short, removed; none
/// there is nothing to do.
fn stale_removed(tmp: &Path) -> std::io::Result<()> {
    match std::fs::remove_file(tmp) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e),
        _ => Ok(()),
    }
}

/// `bytes` written to a new file at `path`, on disk before it is
/// renamed, so a power cut leaves either file whole, not an empty one.
fn written(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    let mut file = std::fs::File::create(path)?;
    std::io::Write::write_all(&mut file, bytes)?;
    file.sync_all()
}

/// Whether the file at `path` itself, not one a link points at, is
/// read-only.
fn read_only(path: &Path) -> bool {
    std::fs::symlink_metadata(path).is_ok_and(|meta| meta.permissions().readonly())
}
