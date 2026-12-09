//! What one episode comes to, from the sources' views read together.

use super::facts::Holdings;
use super::told::Reason;
use super::view::{SourceView, Standing};

/// What one episode comes to.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Class {
    /// A source that can be asked holds it.
    Playable,
    /// It cannot be played now, for this reason.
    Held(Reason),
    /// Not known: a source may yet say it holds it.
    Open,
}

impl Class {
    pub(super) const fn withheld(self) -> Option<Reason> {
        match self {
            Self::Held(reason) => Some(reason),
            Self::Playable | Self::Open => None,
        }
    }
}

/// The sources' views, read together.
pub(super) struct United<'v> {
    pub(super) views: &'v [SourceView],
}

impl<'v> United<'v> {
    pub(super) fn held(&self, standing: Standing) -> impl Iterator<Item = &'v Holdings> + '_ {
        self.views
            .iter()
            .filter_map(move |view| view.held(standing))
    }

    /// What an episode comes to, given whether a source `has` it.
    /// The first of these that is true: a source that can be asked
    /// has it; one that cannot be asked, or did not answer, has it; a source may yet say
    /// it has it; a source that may have it cannot be asked; every
    /// source answered and none has it.
    pub(super) fn class(&self, has: impl Fn(&Holdings) -> bool) -> Class {
        if self.held(Standing::Usable).any(&has) {
            Class::Playable
        } else if self
            .views
            .iter()
            .filter_map(SourceView::held_back)
            .any(&has)
        {
            Class::Held(Reason::SourceUnreachable)
        } else if self.views.is_empty() || self.views.iter().any(SourceView::open) {
            Class::Open
        } else if self.views.iter().any(SourceView::silent) {
            Class::Held(Reason::SourceUnreachable)
        } else {
            Class::Held(Reason::NotHostedYet)
        }
    }

    /// What `episode` comes to: a whole episode by who holds it, an
    /// extra by who lists it.
    pub(super) fn class_of(&self, episode: f64) -> Class {
        if episode.fract() != 0.0 {
            return self.class(|held| held.lists(episode));
        }
        // A number no whole episode can have is held by nobody.
        let number = (episode >= 1.0 && episode <= f64::from(u32::MAX))
            .then(|| format!("{episode:.0}").parse::<u32>().ok())
            .flatten();
        self.class(|held| number.is_some_and(|n| held.holds(n)))
    }

    /// The highest whole episode any source holds.
    pub(super) fn top(&self) -> Option<u32> {
        self.views
            .iter()
            .filter_map(|view| view.facts.held()?.reach)
            .max()
    }
}
