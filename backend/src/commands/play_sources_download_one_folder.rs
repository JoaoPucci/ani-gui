//! Whether two paths are one folder, as the filesystem holding them
//! answers. Split from [`super`] for the per-file complexity bar.

use std::path::Path;

/// Whether `a` and `b` are one folder on the filesystem that holds
/// them: both are there, and are the same folder. One that ignores
/// case finds a folder under a name differing only in case, and a link
/// is another name for the folder it leads to.
#[cfg(unix)]
pub(in crate::commands) fn one_folder(a: &Path, b: &Path) -> bool {
    use std::os::unix::fs::MetadataExt;
    match (std::fs::metadata(a), std::fs::metadata(b)) {
        (Ok(a), Ok(b)) => a.is_dir() && b.is_dir() && a.dev() == b.dev() && a.ino() == b.ino(),
        _ => false,
    }
}

/// [`one_folder`] on Windows, whose standard library gives no folder's
/// identity: the path the system resolves each to, its letters in the
/// case the folder was made with.
#[cfg(windows)]
pub(in crate::commands) fn one_folder(a: &Path, b: &Path) -> bool {
    match (std::fs::canonicalize(a), std::fs::canonicalize(b)) {
        (Ok(ra), Ok(rb)) => ra == rb && ra.is_dir(),
        _ => false,
    }
}
