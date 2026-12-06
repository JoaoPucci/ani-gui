//! How a download tool's run ends, decided from two things alone:
//! whether the tool's tree had gone once it was taken down, and how
//! the run stopped being driven — the tool's own exit, the deadline,
//! the caller's stop, or a failure of the drive itself.
//!
//! Split from the runner so the choice between them is a function of
//! two values, with no tool, no process and no clock in it: its cases
//! run on every platform the backend is tested on. The runner's own
//! cases of a tree that outlives its teardown need a shell stub and a
//! kill made to land late, which only a Unix runner has.

use crate::error::{AniError, DownloadToolFailure, Result};

/// How a tool run ended when it did not fail: the tool exited
/// successfully, or the caller's `stop` resolved first and the tool
/// was taken down mid-run for the caller to start again — or, however
/// it ended, its tree was still running when the teardown's wait ran
/// out, and nothing that would meet it may start: not a respawn, not
/// a retry.
#[derive(Debug, PartialEq, Eq)]
pub(super) enum ToolRun {
    Exited,
    Interrupted,
    Outlived,
}

/// How a run stopped being driven, before its tool's tree was taken
/// down.
#[derive(Debug, Clone)]
pub(super) enum Driven {
    /// The caller's stop resolved before the tool exited.
    Stopped,
    /// The deadline passed before the tool exited.
    Deadline,
    /// Waiting on the tool failed, or a report of its own condemned
    /// what it wrote.
    Failed(AniError),
    /// The tool exited by itself, successfully or not.
    Exited { success: bool },
}

/// What the runner's wait came back with: `None` when the caller's
/// stop won, and otherwise the drive's result under the deadline.
pub(super) type Waited =
    Option<std::result::Result<Result<std::process::ExitStatus>, tokio::time::error::Elapsed>>;

impl Driven {
    /// How the run stopped being driven, read off the runner's wait.
    pub(super) fn of(waited: Waited) -> Self {
        match waited {
            None => Self::Stopped,
            Some(Err(_)) => Self::Deadline,
            Some(Ok(Err(e))) => Self::Failed(e),
            Some(Ok(Ok(status))) => Self::Exited {
                success: status.success(),
            },
        }
    }
}

/// What a run ends as, given whether its tree had gone once it was
/// taken down (`tree_gone`) and how it stopped being driven.
///
/// The tree is looked at first, on purpose. A tree that outlives the
/// teardown's ceiling ends the run as outlived whatever else is true of
/// it — nothing respawns or retries beside it, though the caller's
/// sweep of its scratch then runs beside it — and a run cut at its
/// deadline is no exception: it ends as outlived, not as timed out,
/// because a downloader that is still running is the more useful of the
/// two to tell the viewer, and because a timeout is a failure yt-dlp's
/// loop goes on to the ffmpeg fallback from, which a paced run cut at
/// its own ceiling still has the time to start.
///
/// # Errors
/// With the tree gone: [`AniError::TransferTimeout`] for a run the
/// deadline cut, the failure itself for one that failed, and
/// [`AniError::Scraper`] with [`DownloadToolFailure::Exited`] for a
/// tool that exited non-zero.
pub(super) fn run_end(tree_gone: bool, driven: Driven) -> Result<ToolRun> {
    if !tree_gone {
        return Ok(ToolRun::Outlived);
    }
    match driven {
        Driven::Stopped => Ok(ToolRun::Interrupted),
        Driven::Deadline => Err(AniError::TransferTimeout),
        Driven::Failed(e) => Err(e),
        Driven::Exited { success: true } => Ok(ToolRun::Exited),
        Driven::Exited { success: false } => Err(AniError::Scraper {
            failure: DownloadToolFailure::Exited,
        }),
    }
}

/// The runner's last step: take the tool's tree down, wait for it to be
/// gone or for the teardown to give up, and say what the run ends as —
/// [`run_end`] of the teardown's answer and of what the runner's wait
/// came back with. Here, taking the guard, so that a guard whose tree a
/// case decides can stand in for a tool's.
///
/// # Errors
/// As [`run_end`].
pub(super) async fn taken_down(
    child: &mut crate::spawn::TreeKillChild,
    waited: Waited,
) -> Result<ToolRun> {
    let tree_gone = child.take_down().await;
    run_end(tree_gone, Driven::of(waited))
}

#[cfg(test)]
#[path = "download_tool_end_test.rs"]
mod tests;

#[cfg(test)]
#[path = "download_tool_end_prop_test.rs"]
mod prop_tests;
