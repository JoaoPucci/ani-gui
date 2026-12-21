//! The file a write of a kept file replaces: split from `kept_file.rs`
//! for the per-file complexity bar ([`crate::kept_file::replace`]).

use std::path::{Path, PathBuf};

/// The file the links at `path` end at, as the system follows them:
/// `path` itself when it is not a link, or not there. A link's target is
/// not joined to `path`'s folder by hand, since `..` in it means the real
/// folder's parent where that folder is a link, which Windows would
/// collapse by the path's text instead.
///
/// # Errors
/// The links lead nowhere, or round in a loop.
pub(crate) fn written_at(path: &Path) -> std::io::Result<PathBuf> {
    if std::fs::symlink_metadata(path).is_ok_and(|m| m.file_type().is_symlink()) {
        std::fs::canonicalize(path)
    } else {
        Ok(path.to_path_buf())
    }
}
