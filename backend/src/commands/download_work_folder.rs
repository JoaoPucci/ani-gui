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

use std::path::{Path, PathBuf};

use super::parts::{parts_dir, Hold};
use super::ytdlp_output::{anchored, units};

/// The folders whose working folder `dest`'s transfer can use instead
/// of its own, deepest first, under a cap of `max` UTF-16 units: the
/// folders above `dest` up to `root`, the download folder the user
/// chose, whose working folder fits. None where `dest`'s own fits,
/// where there is no cap, or where `dest` is not in `root`; and never
/// a folder above `root`. Measured as given.
#[must_use]
pub(crate) fn candidates<'a>(
    dest: &'a Path,
    root: Option<&Path>,
    max: Option<usize>,
) -> Vec<&'a Path> {
    let (Some(root), Some(max)) = (root, max) else {
        return Vec::new();
    };
    if units(&parts_dir(dest)) <= max || !dest.starts_with(root) {
        return Vec::new();
    }
    dest.ancestors()
        .skip(1)
        .take_while(|dir| dir.starts_with(root))
        .filter(|dir| units(&parts_dir(dir)) <= max)
        .collect()
}

/// The hold a transfer for `target` writes under: in the working folder
/// of the first of the [`candidates`] that takes one and shares a
/// volume with `target`'s folder, so the finished file still moves into
/// place by a rename; in the one beside `target` otherwise, as every
/// transfer whose folder fits does. `root` is the download folder the
/// user chose, and `max` the cap on a working folder.
///
/// # Errors
/// What taking a hold beside `target` reports.
pub(crate) async fn take_for(
    target: &Path,
    root: Option<&Path>,
    max: Option<usize>,
) -> std::io::Result<Hold> {
    let dest = anchored(target.parent().unwrap_or(Path::new("")));
    let root = root.map(anchored);
    let shallower: Vec<PathBuf> = candidates(&dest, root.as_deref(), max)
        .into_iter()
        .map(Path::to_path_buf)
        .collect();
    if !shallower.is_empty() {
        let found = tokio::task::spawn_blocking(move || {
            shallower.iter().find_map(|dir| take_in(dir, &dest))
        })
        .await
        .ok()
        .flatten();
        if let Some(hold) = found {
            return Ok(hold);
        }
    }
    super::parts::take_beside(target, true).await
}

/// A hold in `dir`'s working folder, sweeping what dead downloads left
/// there, if `dir` can be written in and a file there moves into
/// `dest`'s working folder by a rename: the probe of it is moved
/// there, then removed with the probe hold, which removes that
/// working folder too unless another download is using it. That hold
/// sweeps `dest`'s working folder as every transfer into `dest` does,
/// since a subtitle's scratch and a fallback run still write there.
fn take_in(dir: &Path, dest: &Path) -> Option<Hold> {
    let hold = Hold::take(dir, true).ok()?;
    let probe = hold.part(".probe");
    std::fs::File::create(&probe).ok()?;
    let beside = Hold::take(dest, true).ok()?;
    let moved = beside.part(".probe");
    let renamed = std::fs::rename(&probe, &moved).is_ok();
    let _ = std::fs::remove_file(if renamed { &moved } else { &probe });
    drop(beside);
    renamed.then_some(hold)
}

#[cfg(test)]
#[path = "download_work_folder_test.rs"]
mod tests;
