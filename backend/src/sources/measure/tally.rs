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
    /// Of those, files the comparison decided: a fake, or a real dub.
    /// Only these say anything of what the trust lets through, files
    /// that declare nothing of their audio.
    pub compared_dubs: usize,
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
    /// Fewer than [`MIN_COMPARED`] of the subject's dubs were decided
    /// by the comparison.
    TooFewCompared,
    /// The positive control shows the check no longer convicts a copy.
    DetectorBroke,
    /// Nothing in the positive control shows the check works.
    ControlUnproven,
}

/// How many of the subject's dubs the comparison has to have decided
/// for a run with no fake to renew the trust. With no fake among `n`,
/// the rate of fakes is under about three in `n` (the rule of three):
/// fifteen keeps that under one in five. The committed list has
/// eighteen dubs that declare nothing of their audio.
pub const MIN_COMPARED: usize = 15;

/// The counts of `measured`.
#[must_use]
pub fn tally(measured: &[Measured]) -> Tally {
    let mut tally = Tally {
        shows: measured.len(),
        ..Tally::default()
    };
    for show in measured {
        tally.unread += usize::from(!show.complete());
        tally.pages += usize::from(show.dub.page());
        tally.fakes += usize::from(show.dub == Dub::Fake);
        tally.compared_dubs += usize::from(matches!(show.dub, Dub::Fake | Dub::Real));
        tally.no_page += usize::from(show.dub == Dub::NoPage);
        for length in [show.sub_length, show.dub_length] {
            tally.compared += usize::from(length.compared());
            tally.lost += usize::from(length == Length::FarLost);
        }
        if let Some(control) = show.control {
            tally.control.count(control);
        }
    }
    tally
}

impl Controls {
    fn count(&mut self, control: Control) {
        let slot = match control {
            Control::Caught => &mut self.caught,
            Control::Removed => &mut self.removed,
            Control::Declares => &mut self.declares,
            Control::Fixed => &mut self.fixed,
            Control::Broke => &mut self.broke,
            Control::Undecided => &mut self.undecided,
            Control::NotRun => &mut self.not_run,
        };
        *slot += 1;
    }

    /// Whether some show of the control shows the check convicting a
    /// copy today: a fake caught again, or a sub convicted against
    /// itself.
    #[must_use]
    pub const fn proven(&self) -> bool {
        self.caught + self.fixed > 0
    }
}

/// What `tally` does to the trusts. A fake revokes, whatever else the
/// run found, since that direction needs no proof that the check
/// works: the check convicted something. Renewing does: every show
/// answered, at least one dub page settled and [`MIN_COMPARED`] dubs
/// compared, and the control showing the check convicts a copy and
/// nowhere failing to.
#[must_use]
pub const fn outcome(tally: &Tally) -> Outcome {
    if tally.fakes > 0 {
        Outcome::Revoke
    } else if tally.unread > 0 {
        Outcome::Withhold(Withheld::Incomplete)
    } else if tally.pages == 0 {
        Outcome::Withhold(Withheld::NoPages)
    } else if tally.compared_dubs < MIN_COMPARED {
        Outcome::Withhold(Withheld::TooFewCompared)
    } else if tally.control.broke > 0 {
        Outcome::Withhold(Withheld::DetectorBroke)
    } else if tally.control.proven() {
        Outcome::Renew
    } else {
        Outcome::Withhold(Withheld::ControlUnproven)
    }
}

#[cfg(test)]
#[path = "tally_test.rs"]
mod tests;
