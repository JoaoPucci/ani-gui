//! The file a write of a kept file replaces: split from `kept_file.rs`
//! for the per-file complexity bar ([`crate::kept_file::replace`]).

use std::path::Path;

/// How many links in a row [`written_at`] follows, as Linux's own limit.
const MAX_LINKS: usize = 40;

/// The file the links at `path` end at: `path` itself when it is not a
/// link, or not there.
pub(crate) fn written_at(path: &Path) -> std::io::Result<std::path::PathBuf> {
    let mut at = path.to_path_buf();
    for _ in 0..MAX_LINKS {
        if !std::fs::symlink_metadata(&at).is_ok_and(|m| m.file_type().is_symlink()) {
            return Ok(at);
        }
        let to = std::fs::read_link(&at)?;
        at = match at.parent() {
            Some(folder) if to.is_relative() => folder.join(to),
            _ => to,
        };
    }
    Err(std::io::Error::other(format!(
        "{} goes through too many links",
        path.display()
    )))
}
