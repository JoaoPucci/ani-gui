//! Where yt-dlp is told to write a download.
//!
//! yt-dlp reads its `-o` as a template, and before filling it in it
//! expands environment variables in it, with Python's
//! `os.path.expandvars`: `$NAME` and `${NAME}`, and on Windows `%NAME%`
//! too. A download folder whose name holds such a pattern, `$USER-anime`
//! or `%USERPROFILE%`, would send the transfer to another folder, where
//! the app then finds nothing. A `%%` in the template keeps a percent,
//! but nothing keeps a dollar sign: yt-dlp passes `$$` through as two.
//!
//! So the folder is never in the `-o`. yt-dlp runs in the scratch's
//! folder and is given only the scratch's own name, which the app makes
//! ([`super::parts::Hold::part`], `.ani-gui-<pid>-<random>-<n>` and a
//! suffix) out of characters no expansion reads.

use std::ffi::OsString;
use std::path::{Path, PathBuf};

/// The longest working folder Windows starts a process in, in UTF-16
/// units: `MAX_PATH` less the trailing separator and the terminator.
// Not read yet: the red commit pins what the functions below answer.
#[cfg_attr(not(test), allow(dead_code))]
pub(crate) const WINDOWS_WORKING_FOLDER_MAX: usize = 258;

/// The folder yt-dlp runs in, and the `-o` it is given, for a download
/// written to `scratch`.
#[cfg_attr(not(test), allow(dead_code))]
#[must_use]
pub(crate) fn ytdlp_output(scratch: &Path) -> (Option<PathBuf>, OsString) {
    let (dir, output) = ytdlp_output_within(scratch, None);
    (dir.map(Path::to_path_buf), output)
}

/// `path` anchored to the app's own working folder.
#[cfg_attr(not(test), allow(dead_code))]
#[must_use]
pub(crate) fn anchored(path: &Path) -> PathBuf {
    path.to_path_buf()
}

/// [`ytdlp_output`] under a cap of `max` UTF-16 units, if any, on the
/// working folder.
#[cfg_attr(not(test), allow(dead_code))]
#[must_use]
pub(crate) fn ytdlp_output_within(
    scratch: &Path,
    _max: Option<usize>,
) -> (Option<&Path>, OsString) {
    (None, scratch.as_os_str().to_os_string())
}

#[cfg(test)]
#[path = "download_ytdlp_output_test.rs"]
mod tests;
