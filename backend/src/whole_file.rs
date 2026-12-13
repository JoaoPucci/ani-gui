//! Replacing a file whole: the one way the backend saves a file it
//! keeps (the watch history, the settings, the onboarding record, the
//! numbering offsets, the flags cache and overrides, cached images).

use std::path::{Path, PathBuf};

/// Put `bytes` at `path` whole, through the sidecar `<path><suffix>`.
///
/// # Errors
/// The I/O error that stopped the write.
pub fn replace(path: &Path, suffix: &str, bytes: &[u8]) -> std::io::Result<()> {
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir)?;
    }
    let sidecar = sidecar(path, suffix);
    std::fs::write(&sidecar, bytes)?;
    std::fs::rename(&sidecar, path)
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
    replace(&path, suffix, &bytes)
}

/// The sidecar beside `path`: its whole name with `suffix` after it.
fn sidecar(path: &Path, suffix: &str) -> PathBuf {
    let mut name = path.as_os_str().to_owned();
    name.push(suffix);
    PathBuf::from(name)
}

#[cfg(test)]
#[path = "whole_file_test.rs"]
mod tests;
