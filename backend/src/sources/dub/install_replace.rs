//! Putting a file of the record's in place whole, whatever was there:
//! split from `install_file.rs` for the per-file complexity bar.

use std::path::Path;

/// Put `bytes` at `path` whole: written to a temporary file beside it,
/// synced to disk, then renamed over it. Neither a temporary file a
/// write cut short left behind, nor `path` itself, refuses it for being
/// read-only, and one that cannot be put in place is removed again.
pub(super) fn replaced(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    let mut tmp = path.as_os_str().to_owned();
    tmp.push(".tmp");
    let tmp = std::path::PathBuf::from(tmp);
    writable(&tmp)?;
    match std::fs::remove_file(&tmp) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => return Err(e),
        _ => {}
    }
    let put = written(&tmp, bytes).and_then(|()| {
        writable(path)?;
        std::fs::rename(&tmp, path)
    });
    if put.is_err() {
        let _ = std::fs::remove_file(&tmp);
    }
    put
}

/// `bytes` written to a new file at `path`, on disk before it is
/// renamed, so a power cut leaves either file whole, not an empty one.
fn written(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    let mut file = std::fs::File::create(path)?;
    std::io::Write::write_all(&mut file, bytes)?;
    file.sync_all()
}

/// Clear the read-only attribute of `path`, if there is one: Windows
/// refuses a rename over a read-only file, and Win32's `DeleteFileW`
/// refuses to remove one. Unix asks only the directory for either, and
/// a file's mode is left as it is. A link is left alone: the rename
/// replaces the link, and the file it points at is not the record's. A
/// link that is itself read-only refuses the rename, and the write
/// fails, as it did before links were told apart.
#[cfg(windows)]
#[allow(
    clippy::permissions_set_readonly_false,
    reason = "Windows only, where it clears the read-only attribute and nothing else"
)]
fn writable(path: &Path) -> std::io::Result<()> {
    match std::fs::symlink_metadata(path) {
        Ok(meta) if !meta.file_type().is_symlink() && meta.permissions().readonly() => {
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
