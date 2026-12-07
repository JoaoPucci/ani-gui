//! What one source says of a show in one audio, as the merge reads
//! it.

use crate::offer::resume;
use crate::sources::{SourceError, Survey, Version};

/// What a source holds of a show in one audio.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct Holdings {
    /// The highest whole episode it holds. `None` when how far it
    /// goes was not read.
    pub reach: Option<u32>,
    /// Whole episodes up to its reach that it is known not to hold.
    pub absent: Vec<u32>,
    /// The labels of what it lists beside whole episodes.
    pub extras: Vec<String>,
    /// The copies of the show it lists.
    pub versions: Vec<Version>,
}

impl From<Survey> for Holdings {
    fn from(survey: Survey) -> Self {
        Self {
            reach: survey.reach,
            absent: Vec::new(),
            extras: survey.extras,
            versions: survey.versions,
        }
    }
}

impl Holdings {
    /// Whether there is anything here to play, or anything unread
    /// that may be.
    pub(super) fn holds_anything(&self) -> bool {
        self.reach != Some(0) || !self.extras.is_empty()
    }

    /// Whether whole episode `episode` is held.
    pub(super) fn holds(&self, episode: u32) -> bool {
        episode >= 1
            && self.reach.is_some_and(|reach| episode <= reach)
            && !self.absent.contains(&episode)
    }

    /// Whether the extra numbered `extra` is listed.
    pub(super) fn lists(&self, extra: f64) -> bool {
        resume::extra_numbers(&self.extras).contains(&extra)
    }
}

/// What a source says of a show in one audio.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Facts {
    /// Nothing: it was not asked, did not answer, or its answer
    /// settled nothing.
    Unknown,
    /// It does not have the show.
    NotCarried,
    /// Its list names nothing for the show: read as not having it,
    /// and an inference where [`Self::NotCarried`] is an answer.
    NothingNamed,
    /// It has the show, and holds this of it.
    Carried(Holdings),
}

impl Facts {
    /// What a source's answer to "how far do you go" comes to.
    #[must_use]
    pub fn of(answer: &Result<Survey, SourceError>) -> Self {
        match answer {
            Ok(survey) => Self::Carried(survey.clone().into()),
            Err(SourceError::NotCarried) => Self::NotCarried,
            Err(SourceError::NothingNamed) => Self::NothingNamed,
            Err(
                SourceError::Unreachable(_)
                | SourceError::Inconclusive
                | SourceError::NoSuchEpisode,
            ) => Self::Unknown,
        }
    }

    /// What is held, when the source has anything of the show.
    pub(super) fn held(&self) -> Option<&Holdings> {
        match self {
            Self::Carried(held) if held.holds_anything() => Some(held),
            _ => None,
        }
    }

    /// Whether the source says the show is not on it, in this audio.
    pub(super) fn denies(&self) -> bool {
        match self {
            Self::NotCarried | Self::NothingNamed => true,
            Self::Carried(held) => !held.holds_anything(),
            Self::Unknown => false,
        }
    }
}
