//! "Can this show be played?", as a card on a list of shows asks it.
//!
//! A card is drawn as playable, left out, or drawn as it always is,
//! on one verdict about a show in one audio. Each source that is
//! switched on and can address the show says what it knows, in the
//! sources' order, and [`verdict`] reads what they said:
//!
//! - **yes** when any of them said the show is there;
//! - **no** when every one of them said, definitely, that it is not;
//! - **out of reach** when at least one of them was asked and could
//!   not be reached, and every other one could not be asked now
//!   (resting, or switched off): none answered anything;
//! - **not known** otherwise. A source that could not be asked, could
//!   not be reached, or whose answer settled nothing leaves the
//!   verdict not known, however many others said no.
//!
//! Nothing is left out on a verdict that is not known: a page draws
//! such a card as it draws one nothing was asked about.

use crate::sources::SourceError;

#[path = "card_check.rs"]
mod checked;

pub use checked::check;
#[cfg(test)]
pub(crate) use checked::traverse_in;
pub(crate) use checked::Denied;

/// What one source said of a show in one audio, as a card reads it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Said {
    /// The show is there.
    Yes,
    /// The show is definitely not there.
    No,
    /// Nothing that settles it.
    NotKnown,
    /// It could be asked, was, and could not be reached.
    Unreached,
    /// It could not be asked (down, or switched off) and what it kept
    /// says no no: nothing settles it, and it was not tried.
    Unasked,
}

/// What a card is told of whether its show can be played.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Verdict {
    /// A source that can be asked has the show.
    Yes,
    /// Every source that can address the show definitely does not
    /// have it.
    No,
    /// None of the others.
    NotKnown,
    /// Not known, and no source answered anything: at least one was
    /// asked and could not be reached, and every other one could not
    /// be asked now. A no, kept or fresh, and an answer that settled
    /// nothing, whether or not a request went out for it, are answers.
    Unreached,
}

/// The verdict on what the sources `said`, one each, in any order.
#[must_use]
pub fn verdict(said: &[Said]) -> Verdict {
    if said.contains(&Said::Yes) {
        Verdict::Yes
    } else if !said.is_empty() && said.iter().all(|s| *s == Said::No) {
        Verdict::No
    } else if said.contains(&Said::Unreached)
        && said
            .iter()
            .all(|s| matches!(s, Said::Unreached | Said::Unasked))
    {
        // One was tried, and every one tried could not be reached:
        // those that could not be asked were not tried.
        Verdict::Unreached
    } else {
        Verdict::NotKnown
    }
}

impl Said {
    /// What a source's answer to "do you carry the show" comes to,
    /// from a source that can be asked now (`usable`) or one that
    /// cannot.
    #[must_use]
    pub fn of(answer: &Result<bool, SourceError>, usable: bool) -> Self {
        match answer {
            Ok(true) if usable => Self::Yes,
            // A no it kept stands while it cannot be asked.
            Ok(false) | Err(SourceError::NotCarried | SourceError::NothingNamed) => Self::No,
            // What a source that cannot be asked holds exists, and
            // cannot be played now; and it was not tried.
            _ if !usable => Self::Unasked,
            Err(SourceError::Unreachable(_)) => Self::Unreached,
            Ok(true) | Err(SourceError::Inconclusive | SourceError::NoSuchEpisode) => {
                Self::NotKnown
            }
        }
    }
}

/// The check's answer to a card, `offer` as the sources' kept facts
/// put it, told the card's `verdict`: playable on a yes, a verdict of
/// not playable on a no, and no verdict otherwise.
#[must_use]
pub fn told(
    mut offer: crate::offer::merge::ShowOffer,
    verdict: Verdict,
) -> crate::offer::merge::ShowOffer {
    let (available, unsettled) = match verdict {
        Verdict::Yes => (true, None),
        Verdict::No => (false, None),
        Verdict::NotKnown => (false, Some(crate::offer::merge::Unsettled::Unanswered)),
        Verdict::Unreached => (false, Some(crate::offer::merge::Unsettled::Unreachable)),
    };
    if (offer.available, offer.unsettled) == (available, unsettled) {
        return offer;
    }
    offer.available = available;
    offer.unsettled = unsettled;
    crate::offer::merge::remarked(offer)
}

#[cfg(test)]
#[path = "card_test.rs"]
mod tests;

#[cfg(test)]
#[path = "card_prop_test.rs"]
mod prop_tests;
