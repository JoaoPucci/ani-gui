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
use crate::sources::{Addressing, Budget, CopyServed, EpisodeAsk, ShowQuery, SourceId};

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
        self.steps
            .iter()
            .any(|step| step.skip == Some(Skip::Unusable))
    }
}

/// The copies a play takes ([`taken`]): whether a copy named and not
/// served falls back to the numbered one, and whether the numbered copy
/// may be served in another.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Copies {
    /// A play's: a copy named falls back, and the numbered copy is
    /// asked of every source after the named one. A play naming no copy
    /// takes the copy that has the episode.
    FallBack,
    /// A range that started on the named copy keeps it: no other copy
    /// serves.
    KeepNamed,
    /// A range in the numbered copy, or the first episode of any range:
    /// a copy named falls back, and the numbered copy is served in no
    /// other.
    KeepNumbered,
}

/// The plan for `ask` of `show`, over the sources `views` names, at
/// `now`. See the module docs.
#[must_use]
pub fn plan(ask: &EpisodeAsk, show: &ShowQuery, views: &[View], now: u64, copies: Copies) -> Plan {
    let mut views: Vec<&View> = views.iter().collect();
    views.sort_by_key(|view| view.id.position());
    let mut steps = Vec::with_capacity(views.len() * 2);
    let named = ask.version.is_some();
    for view in &views {
        steps.push(step(view, Which::AsAsked, ask, show, now));
    }
    if named && copies != Copies::KeepNamed {
        for view in &views {
            steps.push(step(view, Which::Default, ask, show, now));
        }
    }
    Plan { steps }
}

/// One source's step for `which` copy of `ask`.
fn step(view: &View, which: Which, ask: &EpisodeAsk, show: &ShowQuery, now: u64) -> Step {
    // The numbered copy: the copy asked for when none is named, and
    // the copy a default step asks for. Its notes are the source's
    // notes of the episode; a named copy has none of its own.
    let numbered = which == Which::Default || ask.version.is_none();
    let skip = if !can_address(view.addressing, numbered, ask, show) {
        Some(Skip::CannotAddress)
    } else if numbered && view.notes.not_there(now) {
        Some(Skip::NotThere)
    } else if numbered && view.notes.bad(now) {
        Some(Skip::KnownBad)
    } else if !view.usable {
        Some(Skip::Unusable)
    } else {
        None
    };
    Step {
        source: view.id,
        which,
        skip,
    }
}

/// Whether a source addressed by `addressing` can be put `ask` of
/// `show`, in the numbered copy or not. A source with a list of its
/// own can be put anything; one asked by tracker number, only a whole
/// episode within the catalogue's count, in the numbered copy, of a
/// show it addresses.
fn can_address(addressing: Addressing, numbered: bool, ask: &EpisodeAsk, show: &ShowQuery) -> bool {
    match addressing {
        Addressing::ByOwnListing => true,
        Addressing::ByTrackerNumber => {
            numbered
                && addressing.addresses(show)
                && ask
                    .number()
                    .is_some_and(|n| show.episode_count.is_none_or(|count| n <= count))
        }
    }
}

/// The copy a play holding to `copies` takes an answer served in
/// `copy` as, from a step asking for `which` copy, `named` when it asks
/// for a copy the ask names: `None` when the play does not take it.
///
/// An answer in the copy its step asked for is taken as asked, and the
/// copy the play names is taken as named whichever step it served. The
/// numbered copy served for a named one is the default copy the play
/// falls to, taken at once, unless the play keeps to the named copy.
/// Another copy is no answer to a named ask, nor to a range: a play
/// naming no copy alone takes it.
#[must_use]
pub fn taken(which: Which, named: bool, copies: Copies, copy: CopyServed) -> Option<Which> {
    match copy {
        CopyServed::Numbered if named => (copies != Copies::KeepNamed).then_some(Which::Default),
        CopyServed::Named => Some(Which::AsAsked),
        CopyServed::Numbered => Some(which),
        CopyServed::Other => (!named && copies == Copies::FallBack).then_some(which),
    }
}

/// How the rest of a range asks, from the copy its first episode was
/// served in: the copy named, kept for every episode, or the numbered
/// copy, asked for with no copy named and served in no other. One
/// download is one copy throughout.
#[must_use]
pub fn range_after_first(named: Option<&str>, first: Which) -> (Option<String>, Copies) {
    match (named, first) {
        (Some(named), Which::AsAsked) => (Some(named.to_string()), Copies::KeepNamed),
        _ => (None, Copies::KeepNumbered),
    }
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
    match addressing {
        Addressing::ByTrackerNumber => Budget {
            first_answer: None,
            total: BY_NUMBER,
        },
        Addressing::ByOwnListing => Budget {
            first_answer: (!heard || trial_due).then_some(FIRST_ANSWER),
            total: BY_LISTING,
        },
    }
}

#[cfg(test)]
#[path = "plan_test.rs"]
pub(crate) mod tests;

#[cfg(test)]
#[path = "plan_prop_test.rs"]
mod prop_tests;
