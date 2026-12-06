//! What a run ends as, for every pair of whether its tree went and how
//! it stopped being driven. No tool and no wait on a real clock — the
//! one process is the last step's, a child that exits at once — so
//! these run wherever the backend's tests do, Windows included, which
//! the runner's own cases of a tree that outlives its teardown cannot.

use super::{run_end, taken_down, Driven, ToolRun};
use crate::error::{AniError, DownloadToolFailure};
use crate::spawn::TreeKillChild;

const TIMED_OUT: &str = "error.download.transfer_timeout";
const TOOL_LOST: &str = "error.download.tool_lost";
const TOOL_FAILED: &str = "error.download.tool_failed";
const FFMPEG_MISSING: &str = "error.download.ffmpeg_missing";

/// The failure of a tool the app lost hold of while waiting on it.
fn lost() -> AniError {
    AniError::Scraper {
        failure: DownloadToolFailure::Lost,
    }
}

/// What a run ends as, its error by its key.
fn end(tree_gone: bool, driven: Driven) -> Result<ToolRun, &'static str> {
    run_end(tree_gone, driven).map_err(|e| e.key())
}

/// The deadline and a tree that will not go away, both at once: the run
/// is outlived, not timed out. The order is deliberate — a downloader
/// that is still running is the more useful of the two to tell the
/// viewer, and an outlived run is the one nothing is started beside —
/// and this is the case that holds it on every platform.
#[test]
fn a_run_cut_at_its_deadline_whose_tree_will_not_go_away_is_outlived_not_timed_out() {
    let got = end(false, Driven::Deadline);
    assert_ne!(
        got,
        Err(TIMED_OUT),
        "the deadline passed and the tree outlived its teardown: the run is outlived, not \
         timed out"
    );
    assert_eq!(got, Ok(ToolRun::Outlived));
}

/// Its sibling, which differs only in the tree: the deadline alone is
/// still the transfer's timeout.
#[test]
fn a_run_cut_at_its_deadline_whose_tree_went_is_the_transfer_timeout() {
    assert_eq!(end(true, Driven::Deadline), Err(TIMED_OUT));
}

/// Every pair. A tree that did not go ends the run as outlived however
/// it stopped; with the tree gone the run ends as it stopped.
#[test]
fn every_pair_of_tree_and_stop_ends_as_the_table_says() {
    let ok = Driven::Exited { success: true };
    let failed = Driven::Exited { success: false };
    let table = [
        (false, Driven::Stopped, Ok(ToolRun::Outlived)),
        (false, Driven::Deadline, Ok(ToolRun::Outlived)),
        (false, Driven::Failed(lost()), Ok(ToolRun::Outlived)),
        (
            false,
            Driven::Failed(AniError::FfmpegMissing),
            Ok(ToolRun::Outlived),
        ),
        (false, ok.clone(), Ok(ToolRun::Outlived)),
        (false, failed.clone(), Ok(ToolRun::Outlived)),
        (true, Driven::Stopped, Ok(ToolRun::Interrupted)),
        (true, Driven::Deadline, Err(TIMED_OUT)),
        (true, Driven::Failed(lost()), Err(TOOL_LOST)),
        (
            true,
            Driven::Failed(AniError::FfmpegMissing),
            Err(FFMPEG_MISSING),
        ),
        (true, ok, Ok(ToolRun::Exited)),
        (true, failed, Err(TOOL_FAILED)),
    ];
    for (tree_gone, driven, want) in table {
        let case = format!("tree gone: {tree_gone}, stopped: {driven:?}");
        assert_eq!(end(tree_gone, driven), want, "{case}");
    }
}

/// A tool's exit with `code`, as the platform reports one.
fn exited(code: u8) -> std::process::ExitStatus {
    #[cfg(unix)]
    {
        use std::os::unix::process::ExitStatusExt;
        // A wait status carries the exit code in its second byte.
        std::process::ExitStatus::from_raw(i32::from(code) << 8)
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::ExitStatusExt;
        std::process::ExitStatus::from_raw(u32::from(code))
    }
}

/// The error of a deadline that passed, which only a wait can make.
async fn elapsed() -> tokio::time::error::Elapsed {
    tokio::time::timeout(std::time::Duration::ZERO, std::future::pending::<()>())
        .await
        .expect_err("a wait on nothing ends at its deadline")
}

/// What the runner's wait comes back with reads as how the run stopped:
/// the caller's stop, the deadline, a failure of the drive, and the
/// tool's exit either way.
#[tokio::test(start_paused = true)]
async fn the_runners_wait_reads_as_how_the_run_stopped() {
    assert!(matches!(Driven::of(None), Driven::Stopped));
    assert!(matches!(
        Driven::of(Some(Err(elapsed().await))),
        Driven::Deadline
    ));
    assert!(matches!(
        Driven::of(Some(Ok(Err(lost())))),
        Driven::Failed(AniError::Scraper {
            failure: DownloadToolFailure::Lost
        })
    ));
    assert!(matches!(
        Driven::of(Some(Ok(Ok(exited(0))))),
        Driven::Exited { success: true }
    ));
    assert!(matches!(
        Driven::of(Some(Ok(Ok(exited(1))))),
        Driven::Exited { success: false }
    ));
}

/// The runner's own two steps together, as it takes them: a wait the
/// deadline ended, read and then decided beside a tree that did not go,
/// is outlived; beside one that went, the transfer's timeout.
#[tokio::test(start_paused = true)]
async fn a_wait_the_deadline_ended_is_decided_by_the_tree() {
    let beside_a_tree_still_running = end(false, Driven::of(Some(Err(elapsed().await))));
    assert_ne!(beside_a_tree_still_running, Err(TIMED_OUT));
    assert_eq!(beside_a_tree_still_running, Ok(ToolRun::Outlived));
    assert_eq!(
        end(true, Driven::of(Some(Err(elapsed().await)))),
        Err(TIMED_OUT)
    );
}

/// A tree the case decides, standing in for a tool's: still running
/// however often it is asked to die, or already gone.
struct TreeThatIs {
    running: bool,
}

impl crate::spawn::Tree for TreeThatIs {
    fn running(&mut self) -> bool {
        self.running
    }

    fn kill(&mut self) {}
}

/// A guard over a child that has exited by itself, whose tree is
/// `running` or gone, with its teardown's ceiling on tokio's clock: on
/// a paused clock a teardown that waits it out costs no real time.
async fn guard_of_a_tree_that_is(running: bool) -> TreeKillChild {
    let mut cmd = if cfg!(windows) {
        let mut c = tokio::process::Command::new("cmd");
        c.args(["/C", "exit 0"]);
        c
    } else {
        tokio::process::Command::new("true")
    };
    let child = cmd
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .spawn()
        .expect("spawn");
    let mut guard =
        TreeKillChild::with_tree(child, Box::new(TreeThatIs { running })).on_tokio_clock();
    guard.wait().await.expect("the child exits");
    guard
}

/// The runner's last step asks the teardown itself whether the tree
/// went, and decides by its answer: past a deadline, a guard whose tree
/// never goes ends the run as outlived, not timed out, and one whose
/// tree has gone ends it as the transfer's timeout. What holds, on
/// every platform, that a real teardown's answer is what reaches
/// [`run_end`]; that a real tool's tree reaches the teardown is the
/// end-to-end downloads', on Unix.
#[tokio::test(start_paused = true)]
async fn the_runners_last_step_decides_by_the_teardowns_own_answer() {
    let mut never_goes = guard_of_a_tree_that_is(true).await;
    let got = taken_down(&mut never_goes, Some(Err(elapsed().await)))
        .await
        .map_err(|e| e.key());
    assert_ne!(
        got,
        Err(TIMED_OUT),
        "the deadline passed and the tree outlived its teardown: the run is outlived, not \
         timed out"
    );
    assert_eq!(got, Ok(ToolRun::Outlived));
    let mut gone = guard_of_a_tree_that_is(false).await;
    let got = taken_down(&mut gone, Some(Err(elapsed().await)))
        .await
        .map_err(|e| e.key());
    assert_eq!(got, Err(TIMED_OUT));
}
