//! The situations every writer that goes through [`crate::whole_file`]
//! is tested in: a write that fails after its sidecar exists, a
//! sidecar an earlier write left behind, and a target that is
//! read-only.

use std::path::{Path, PathBuf};

/// The sidecar a writer with `suffix` writes through, beside `path`.
pub(crate) fn sidecar(path: &Path, suffix: &str) -> PathBuf {
    let mut name = path.as_os_str().to_owned();
    name.push(suffix);
    PathBuf::from(name)
}

/// A folder with something in it at `path`: no rename replaces it, on
/// any platform, so a write to `path` fails after its sidecar was
/// written.
pub(crate) fn folder_at(path: &Path) {
    std::fs::create_dir_all(path).expect("mkdir");
    std::fs::write(path.join("keep"), b"inside").expect("write inside");
}

/// `path` made read-only: the mode's write bits cleared on Unix, the
/// read-only attribute set on Windows.
pub(crate) fn read_only(path: &Path) {
    let mut perms = std::fs::metadata(path).expect("meta").permissions();
    perms.set_readonly(true);
    std::fs::set_permissions(path, perms).expect("read-only");
}

/// What a write cut short leaves at `sidecar` when the profile was then
/// copied from read-only media or restored from a backup: part of a
/// body, read-only.
pub(crate) fn stale_read_only(sidecar: &Path) {
    if let Some(dir) = sidecar.parent() {
        std::fs::create_dir_all(dir).expect("mkdir");
    }
    std::fs::write(sidecar, b"half a write from a run that ended").expect("stale");
    read_only(sidecar);
}

/// Whether `path` still carries the read-only attribute.
#[cfg(windows)]
pub(crate) fn is_read_only(path: &Path) -> bool {
    std::fs::metadata(path)
        .expect("meta")
        .permissions()
        .readonly()
}

/// Clear the attribute again, so the test's folder can be removed.
#[cfg(windows)]
#[allow(
    clippy::permissions_set_readonly_false,
    reason = "Windows only, where it clears the read-only attribute and nothing else"
)]
pub(crate) fn writable_again(path: &Path) {
    let mut perms = std::fs::metadata(path).expect("meta").permissions();
    perms.set_readonly(false);
    std::fs::set_permissions(path, perms).expect("writable again");
}
