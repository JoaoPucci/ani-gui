//! Which sources one play asks, in what order, and which it skips:
//! the plan every way of starting a video runs.
//!
//! A play, the player's preparation of the next episode, a download
//! of one episode or of a range, and the two hand-offs (an external
//! player, Syncplay) each ask for one episode of one show. [`plan`]
//! decides, from the ask, the show and what is known of each source,
//! which sources are asked and in what order. It is pure: it reads no
//! clock and asks nothing. [`super::run`] runs it.
//!
//! The order is the registry's, filtered by what each source can
//! address:
//!
//! | Ask | Sources that can address it, in order |
//! |---|---|
//! | A whole episode of a show with a tracker number, no copy named | every source |
//! | A whole episode of a show known to have no tracker number | the sources with a list of their own |
//! | An extra, or an episode past the catalogue's count | the sources with a list of their own |
//! | A copy other than the numbered one | the sources with a list of their own, then the default copy, as asked of every source |
//!
//! A source asked by tracker number is first in the registry's order,
//! so a source with a list of its own is never asked before one that
//! can play the episode by number.
//!
//! A source is skipped at once when it cannot address the ask, when
//! its own note says it does not have the episode and is under an
//! hour old, when its file for the episode in this audio is known to
//! be the wrong one, or when it cannot be asked now (switched off
//! sources are never handed to the plan; one that is down and not due
//! a trial is). Why each was skipped is kept, since what a play says
//! when nothing is served depends on it.

use std::time::Duration;

use crate::sources::notes::Notes;
use crate::sources::{Addressing, Budget, EpisodeAsk, ShowQuery, SourceId};

/// What the plan is told of one source.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct View {
    /// The source.
    pub id: SourceId,
    /// How a show is addressed on it.
    pub addressing: Addressing,
    /// Whether it can be asked now.
    pub usable: bool,
    /// What it noted of the episode in the audio asked.
    pub notes: Notes,
}

/// Which copy a step asks for.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Which {
    /// The copy the ask names, or the numbered one when it names none.
    AsAsked,
    /// The numbered copy, asked for after the copy named was not
    /// served.
    Default,
}

/// Why a source was not asked.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Skip {
    /// It cannot be put this ask.
    CannotAddress,
    /// Its own note says it does not have the episode, and is under an
    /// hour old.
    NotThere,
    /// Its file for the episode in this audio is known to be the wrong
    /// one.
    KnownBad,
    /// It cannot be asked now.
    Unusable,
}

/// One source's place in a plan.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Step {
    /// The source.
    pub source: SourceId,
    /// The copy it is asked for.
    pub which: Which,
    /// Why it is not asked, when it is not.
    pub skip: Option<Skip>,
}

/// What a play asks, in order.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Plan {
    /// Every source in the order the plan takes them, asked or not.
    pub steps: Vec<Step>,
}

impl Plan {
    /// The steps that are asked, in order.
    pub fn asked(&self) -> impl Iterator<Item = &Step> {
        self.steps.iter().filter(|step| step.skip.is_none())
    }

    /// Whether a source that could have answered was skipped because
    /// it cannot be asked now.
    #[must_use]
    pub fn skipped_unusable(&self) -> bool {
        false
    }
}

/// Whether a copy named and not served falls back to the numbered one.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Copies {
    /// It does, and the numbered copy is asked of every source after
    /// the named one.
    FallBack,
    /// It does not: a range that started on the named copy keeps it.
    KeepNamed,
}

/// The plan for `ask` of `show`, over the sources `views` names, at
/// `now`. See the module docs.
#[must_use]
pub fn plan(ask: &EpisodeAsk, show: &ShowQuery, views: &[View], now: u64, copies: Copies) -> Plan {
    let _ = (ask, show, views, now, copies);
    Plan::default()
}

/// How the rest of a range asks, from the copy its first episode was
/// served in: the copy named, kept for every episode, or the numbered
/// copy, asked for with no copy named. One copy for the whole range.
#[must_use]
pub fn range_after_first(named: Option<&str>, first: Which) -> (Option<String>, Copies) {
    let _ = (named, first);
    (None, Copies::FallBack)
}

/// How long a source asked by tracker number has for one episode.
pub const BY_NUMBER: Duration = Duration::from_secs(6);

/// How long a source with a list of its own has for one episode.
pub const BY_LISTING: Duration = Duration::from_secs(20);

/// How long a source with a list of its own that has not answered
/// since the app started, or is due a trial, has to give its first
/// answer.
pub const FIRST_ANSWER: Duration = Duration::from_secs(5);

/// How long a source addressed by `addressing` has for one episode:
/// [`BY_NUMBER`] for one asked by tracker number; [`BY_LISTING`] for one
/// with a list of its own, with its first answer due within
/// [`FIRST_ANSWER`] unless it was `heard` since the app started and is
/// not `trial_due`.
#[must_use]
pub fn budget(addressing: Addressing, heard: bool, trial_due: bool) -> Budget {
    let _ = (addressing, heard, trial_due);
    Budget::default()
}

#[cfg(test)]
#[path = "plan_test.rs"]
pub(crate) mod tests;

#[cfg(test)]
#[path = "plan_prop_test.rs"]
mod prop_tests;
