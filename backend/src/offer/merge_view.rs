//! One source as the merge sees it: whether it can be asked now, and
//! what it says.

use super::facts::{Facts, Holdings};

/// Whether a source can be asked now.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Standing {
    /// It can: what it holds can be played.
    Usable,
    /// It cannot. What it holds exists, and cannot be played now.
    Unusable,
    /// It was asked for this answer and did not answer, or, on a
    /// viewer's ask to check again, it cannot be asked and what it
    /// kept holds the show. What it kept from before exists and
    /// cannot be played now, and it may hold more than that. Its
    /// silence denies nothing.
    Silent,
}

/// One source, as the merge sees it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SourceView {
    /// Whether it can be asked now.
    pub standing: Standing,
    /// What it says of the show.
    pub facts: Facts,
    /// Whether a reading of it is still out, to land after this
    /// answer.
    pub pending: bool,
}

impl SourceView {
    /// What is held, when the source has standing `standing` and has
    /// anything of the show.
    pub(super) fn held(&self, standing: Standing) -> Option<&Holdings> {
        self.facts.held().filter(|_| self.standing == standing)
    }

    /// What is held, when the source has anything of the show and
    /// what it holds cannot be played now.
    pub(super) fn held_back(&self) -> Option<&Holdings> {
        self.facts
            .held()
            .filter(|_| self.standing != Standing::Usable)
    }

    /// Whether the source says the show is not on it: a source that
    /// did not answer says nothing, whatever it kept.
    pub(super) fn denies(&self) -> bool {
        self.standing != Standing::Silent && self.facts.denies()
    }

    /// Whether the source may hold more than it says and cannot be
    /// asked: it did not answer, or it cannot be asked and never read
    /// how far it goes.
    pub(super) fn silent(&self) -> bool {
        self.standing == Standing::Silent
            || self.facts == Facts::Unknown
            || self
                .held(Standing::Unusable)
                .is_some_and(|held| held.reach.is_none())
    }

    /// Whether the source may yet say it holds more: a reading of it
    /// is out, or it can be asked and has not read how far it goes.
    pub(super) fn open(&self) -> bool {
        self.pending
            || self
                .held(Standing::Usable)
                .is_some_and(|held| held.reach.is_none())
    }
}

/// The furthest whole episode a source that can be asked reaches.
/// `None` when none holds the show with a reach it read.
#[must_use]
pub fn reach_together(views: &[SourceView]) -> Option<u32> {
    views
        .iter()
        .filter_map(|view| view.held(Standing::Usable)?.reach)
        .max()
}

/// Whether a source that can be asked holds anything of the show.
#[must_use]
pub fn anything_playable(views: &[SourceView]) -> bool {
    views
        .iter()
        .any(|view| view.held(Standing::Usable).is_some())
}
