//! The re-measure's counts, and what they do to the trusts. Pure.

use super::found::{Control, Dub, Length, Measured};

/// What the re-measure counted over the whole list.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct Tally {
    /// Shows on the list.
    pub shows: usize,
    /// Shows something asked of the subject went unanswered for.
    pub unread: usize,
    /// The subject's dub pages whose file the check settled.
    pub pages: usize,
    /// Of those, files that were the subject's own sub.
    pub fakes: usize,
    /// Shows the subject has no dub page for.
    pub no_page: usize,
    /// The subject's files held to Kitsu's length.
    pub compared: usize,
    /// Of those, files far from it that the control source's file
    /// near it contradicted.
    pub lost: usize,
    /// The positive control, show by show.
    pub control: Controls,
}

/// The positive control's shows, by what became of each.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct Controls {
    /// [`Control::Caught`].
    pub caught: usize,
    /// [`Control::Removed`].
    pub removed: usize,
    /// [`Control::Declares`].
    pub declares: usize,
    /// [`Control::Fixed`].
    pub fixed: usize,
    /// [`Control::Broke`].
    pub broke: usize,
    /// [`Control::Undecided`].
    pub undecided: usize,
    /// [`Control::NotRun`].
    pub not_run: usize,
}

/// What the re-measure does to the subject's dub trust and the order's.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Outcome {
    /// No fake, every show answered, and the check shown to work: the
    /// trusts stand, measured again on the day of the run.
    Renew,
    /// The subject served a fake: its dub is checked from now on. The
    /// trust is not renewed.
    Revoke,
    /// Nothing is to be written: say why.
    Withhold(Withheld),
}

/// Why a run writes nothing.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Withheld {
    /// Something asked of the subject went unanswered.
    Incomplete,
    /// The subject answered no dub page the check settled.
    NoPages,
    /// The positive control shows the check no longer convicts a copy.
    DetectorBroke,
    /// Nothing in the positive control shows the check works.
    ControlUnproven,
}

/// The counts of `measured`.
#[must_use]
pub fn tally(measured: &[Measured]) -> Tally {
    todo!()
}

impl Controls {
    fn count(&mut self, control: Control) {
        todo!()
    }

    /// Whether some show of the control shows the check convicting a
    /// copy today: a fake caught again, or a sub convicted against
    /// itself.
    #[must_use]
    pub fn proven(&self) -> bool {
        todo!()
    }
}

/// What `tally` does to the trusts. A fake revokes, whatever else the
/// run found, since that direction needs no proof that the check
/// works: the check convicted something. Renewing does: every show
/// answered, at least one dub page settled, and the control showing
/// the check convicts a copy and nowhere failing to.
#[must_use]
pub fn outcome(tally: &Tally) -> Outcome {
    todo!()
}

#[cfg(test)]
#[path = "tally_test.rs"]
mod tests;
