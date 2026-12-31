//! Where yt-dlp is told to write a download.
//!
//! yt-dlp reads its `-o` as a template, and before filling it in it
//! expands environment variables in it, with Python's
//! `os.path.expandvars`: `$NAME` and `${NAME}`, and on Windows `%NAME%`
//! too. A download folder whose name holds such a pattern, `$USER-anime`
//! or `%USERPROFILE%`, would send the transfer to another folder, where
//! the app then finds nothing. A folder named like one of yt-dlp's own
//! fields, `%(id)s`, is filled in as one. Doubling escapes a percent,
//! but yt-dlp keeps a doubled dollar sign doubled, so no escape covers
//! `$`.
//!
//! So the folder is never in the `-o`. yt-dlp runs in the scratch's
//! folder and is given only the scratch's own name (for a show folder
//! too deep for Windows to run a process in, see [`super::work_folder`]
//! and [`ytdlp_output_within`]), which the app makes
//! ([`super::parts::Hold::part`], `.ani-gui-<pid>-<random>-<n>` and a
//! suffix) out of characters no expansion reads. What yt-dlp derives
//! from the name, its `.part`, its fragments and its resume state, it
//! writes beside it, in the folder it runs in.
//!
//! Running elsewhere makes a relative path ambiguous. The search path
//! can name a folder relative to the app's working folder, and whether
//! a relative program path is read from the parent's working folder or
//! the child's is, by Rust's own documentation of `current_dir`, left to
//! the platform. So the tool is spawned by an [`anchored`] path, and
//! the search path it is given has each of its folders anchored too.

use std::ffi::{OsStr, OsString};
use std::path::{Path, PathBuf};

/// The longest working folder Windows starts a process in, in UTF-16
/// units: `MAX_PATH` less the trailing separator and the terminator. A
/// child given a longer one does not start. Measured with the bundled
/// yt-dlp.exe spawned from Rust under wine, 258 starts and 259 does
/// not, and a test pins the same boundary on the Windows runner.
/// Elsewhere a working folder is capped only as every path is, which
/// the `-o` was too.
pub(crate) const WINDOWS_WORKING_FOLDER_MAX: usize = 258;

/// The cap [`ytdlp_output`] works under on this platform.
const WORKING_FOLDER_MAX: Option<usize> = if cfg!(windows) {
    Some(WINDOWS_WORKING_FOLDER_MAX)
} else {
    None
};

#[cfg(test)]
thread_local! {
    /// A cap a case on this thread works under instead of the
    /// platform's ([`CapForTest`]).
    static CAP_FOR_TEST: std::cell::Cell<Option<Option<usize>>> =
        const { std::cell::Cell::new(None) };
}

/// The cap on a working folder that downloads work under: the
/// platform's, or in a case the one it set on its thread.
#[must_use]
pub(crate) fn working_folder_max() -> Option<usize> {
    #[cfg(test)]
    if let Some(cap) = CAP_FOR_TEST.with(std::cell::Cell::get) {
        return cap;
    }
    WORKING_FOLDER_MAX
}

/// A cap set for the cases on this thread until it drops: how a case
/// on a platform with none stages a folder too deep for Windows. It
/// binds a `#[tokio::test]` on its default current-thread runtime,
/// where every read of the cap is on the case's thread; a multi-thread
/// runtime would read the platform's instead.
#[cfg(all(test, unix))]
pub(crate) struct CapForTest;

#[cfg(all(test, unix))]
impl CapForTest {
    pub(crate) fn set(cap: Option<usize>) -> Self {
        CAP_FOR_TEST.with(|c| c.set(Some(cap)));
        Self
    }
}

#[cfg(all(test, unix))]
impl Drop for CapForTest {
    fn drop(&mut self) {
        CAP_FOR_TEST.with(|c| c.set(None));
    }
}

/// The folder yt-dlp runs in, and the `-o` it is given, for a download
/// written to `scratch`, under this platform's cap on a working folder.
/// The scratch is [`anchored`] first: Windows measures a working folder
/// as the full path it names.
#[must_use]
pub(crate) fn ytdlp_output(scratch: &Path) -> (Option<PathBuf>, OsString) {
    let scratch = anchored(scratch);
    let (dir, output) = ytdlp_output_within(&scratch, working_folder_max());
    (dir.map(Path::to_path_buf), output)
}

/// [`ytdlp_output`] under a cap of `max` UTF-16 units, if any, on the
/// working folder, measuring `scratch` as it is given.
///
/// The scratch's own folder and its bare name, when the folder is
/// within the cap. Past it, the deepest of the folder's ancestors that
/// is within it, with the rest of the path as the `-o`, which yt-dlp
/// reads as a template and expands as it used to expand the folder:
///
/// - a percent is doubled, which keeps it from reading as `%NAME%` or
///   as one of yt-dlp's fields;
/// - the rest starts with `.` and a separator, which keeps a first
///   folder named `~name` from reading as that user's home;
/// - a dollar sign has no escape, so a `$NAME` in the rest, the part
///   of the path past the cap, is still expanded.
///
/// A download reaches this only on Windows, and only when no folder
/// from the show's up to the one the user chose has a working folder
/// within the cap that can be written in and shares the show folder's
/// volume ([`super::work_folder`]); otherwise its scratch is in one
/// that fits, and the `-o` is a bare name. So a `$NAME` is expanded
/// only past the cap, in a download whose chosen folder is itself too
/// deep, cannot be written in, or is on another volume than the show's.
/// A path with no folder at all is handed over whole, its percents
/// doubled; no scratch is one.
#[must_use]
pub(crate) fn ytdlp_output_within(scratch: &Path, max: Option<usize>) -> (Option<&Path>, OsString) {
    let fits = |dir: &Path| !dir.as_os_str().is_empty() && max.is_none_or(|max| units(dir) <= max);
    let Some(dir) = scratch.ancestors().skip(1).find(|dir| fits(dir)) else {
        return (None, percent_doubled(scratch.as_os_str()));
    };
    let rest = scratch.strip_prefix(dir).unwrap_or(scratch);
    let output = if Some(dir) == scratch.parent() {
        percent_doubled(rest.as_os_str())
    } else {
        percent_doubled(Path::new(".").join(rest).as_os_str())
    };
    (Some(dir), output)
}

/// A path's length in UTF-16 units, the unit Windows measures it in. A
/// unit that is not Unicode counts as one, as it does there.
pub(crate) fn units(path: &Path) -> usize {
    path.as_os_str().to_string_lossy().encode_utf16().count()
}

/// `units` with every percent doubled.
fn doubled<T: Copy + PartialEq>(units: impl Iterator<Item = T>, percent: T) -> Vec<T> {
    units
        .flat_map(|u| std::iter::repeat_n(u, if u == percent { 2 } else { 1 }))
        .collect()
}

/// `text` with every percent doubled, which yt-dlp reads back as one,
/// whether or not the rest of it is Unicode.
#[cfg(windows)]
fn percent_doubled(text: &OsStr) -> OsString {
    use std::os::windows::ffi::{OsStrExt, OsStringExt};
    OsString::from_wide(&doubled(text.encode_wide(), u16::from(b'%')))
}

/// `text` with every percent doubled, which yt-dlp reads back as one,
/// whether or not the rest of it is Unicode.
#[cfg(unix)]
fn percent_doubled(text: &OsStr) -> OsString {
    use std::os::unix::ffi::{OsStrExt, OsStringExt};
    OsString::from_vec(doubled(text.as_bytes().iter().copied(), b'%'))
}

/// `path` anchored to the app's own working folder when it is relative,
/// for a tool that runs in another one. An empty one, which a unix
/// search path reads as the working folder, is that folder. A path
/// that cannot be anchored is kept as it is.
#[must_use]
pub(crate) fn anchored(path: &Path) -> PathBuf {
    let anchored = if path.as_os_str().is_empty() {
        std::env::current_dir()
    } else {
        std::path::absolute(path)
    };
    anchored.unwrap_or_else(|_| path.to_path_buf())
}

/// A search path with each of its folders [`anchored`]: the PATH
/// yt-dlp looks for ffmpeg through, from the folder it runs in. One
/// that cannot be joined again is kept as it is.
#[must_use]
pub(crate) fn anchored_search_path(search: &OsStr) -> OsString {
    std::env::join_paths(std::env::split_paths(search).map(|p| anchored(&p)))
        .unwrap_or_else(|_| search.to_os_string())
}

#[cfg(test)]
#[path = "download_ytdlp_output_test.rs"]
mod tests;
