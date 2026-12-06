//! What a run ends as, for any pair of whether its tree went and how it
//! stopped being driven: the tree decides first, and only then how the
//! run stopped. Like the table beside it, on every platform.

use super::{run_end, Driven, ToolRun};
use crate::error::{AniError, DownloadToolFailure};
use proptest::prelude::*;

/// A failure the drive of a run can end with: the tool lost while it
/// was waited on, or its own report that it could not repackage what
/// it wrote. Not the transfer's timeout, which a drive never returns —
/// the deadline around it does.
fn any_drive_failure() -> impl Strategy<Value = AniError> {
    prop_oneof![
        Just(AniError::Scraper {
            failure: DownloadToolFailure::Lost,
        }),
        Just(AniError::FfmpegMissing),
    ]
}

/// Any way a run stops being driven.
fn any_driven() -> impl Strategy<Value = Driven> {
    prop_oneof![
        Just(Driven::Stopped),
        Just(Driven::Deadline),
        any_drive_failure().prop_map(Driven::Failed),
        any::<bool>().prop_map(|success| Driven::Exited { success }),
    ]
}

proptest! {
    /// A tree that did not go ends the run as outlived, however the run
    /// stopped — the deadline included.
    #[test]
    fn a_tree_that_did_not_go_ends_every_run_as_outlived(driven in any_driven()) {
        let got = run_end(false, driven.clone());
        prop_assert!(matches!(got, Ok(ToolRun::Outlived)), "{driven:?}: {got:?}");
    }

    /// And nothing else does: with the tree gone, no run is outlived.
    #[test]
    fn a_run_whose_tree_went_is_never_outlived(driven in any_driven()) {
        let got = run_end(true, driven.clone());
        prop_assert!(!matches!(got, Ok(ToolRun::Outlived)), "{driven:?}: {got:?}");
    }

    /// A run is the transfer's timeout exactly when the deadline cut it
    /// and its tree went: never beside a tree still running, and never
    /// for a run that stopped another way.
    #[test]
    fn a_run_times_out_only_when_the_deadline_cut_it_and_its_tree_went(
        tree_gone in any::<bool>(),
        driven in any_driven(),
    ) {
        let got = run_end(tree_gone, driven.clone());
        let timed_out = matches!(got, Err(AniError::TransferTimeout));
        let expected = tree_gone && matches!(driven, Driven::Deadline);
        prop_assert_eq!(timed_out, expected, "tree gone: {}, {:?}: {:?}", tree_gone, driven, got);
    }

    /// With the tree gone, a run ends as it stopped: interrupted by the
    /// caller's stop, failed with the drive's own failure, and exited or
    /// failed by the tool's own exit.
    #[test]
    fn a_run_whose_tree_went_ends_as_it_stopped(driven in any_driven()) {
        let got = run_end(true, driven.clone()).map_err(|e| e.key());
        let want = match &driven {
            Driven::Stopped => Ok(ToolRun::Interrupted),
            Driven::Deadline => Err("error.download.transfer_timeout"),
            Driven::Failed(e) => Err(e.key()),
            Driven::Exited { success: true } => Ok(ToolRun::Exited),
            Driven::Exited { success: false } => Err("error.download.tool_failed"),
        };
        prop_assert_eq!(got, want, "{:?}", driven);
    }
}
