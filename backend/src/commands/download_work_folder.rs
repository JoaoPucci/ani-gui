//! Which folder's working folder a transfer's unfinished files go in.
//!
//! Every download's files go in the working folder of the folder the
//! episode is for ([`super::parts`]), except where that working folder
//! is too deep for yt-dlp to run in: past Windows' cap on a working
//! folder ([`super::ytdlp_output::WINDOWS_WORKING_FOLDER_MAX`]), yt-dlp
//! could only be handed the rest of the path in its `-o`, which it
//! expands. Then the files go in the working folder of the deepest
//! folder that fits, from the episode's own up to the download folder
//! the user chose and never above it, and the app moves the finished
//! file down into place: the same rename it ends every transfer with.

use std::path::Path;

use super::parts::Hold;

/// The folders whose working folder `dest`'s transfer can use instead
/// of its own, deepest first, under a cap of `max` UTF-16 units.
// Not called yet: the red commit pins what it must answer.
#[cfg_attr(not(test), allow(dead_code))]
#[must_use]
pub(crate) fn candidates<'a>(
    _dest: &'a Path,
    _root: Option<&Path>,
    _max: Option<usize>,
) -> Vec<&'a Path> {
    Vec::new()
}

/// The hold a transfer for `target` writes under, inside `root`, the
/// download folder the user chose, under a cap of `max`.
///
/// # Errors
/// What taking a hold beside `target` reports.
pub(crate) async fn take_for(
    target: &Path,
    _root: Option<&Path>,
    _max: Option<usize>,
) -> std::io::Result<Hold> {
    super::parts::take_beside(target, true).await
}

#[cfg(test)]
#[path = "download_work_folder_test.rs"]
mod tests;
