//! A source asked by tracker number, answering for one MyAnimeList
//! entry rather than for a show.
//!
//! One question in the catalogue's reading of a show cannot be
//! answered from Kitsu and the trackers' public data: how many
//! episodes a MyAnimeList entry holds when several Kitsu entries are
//! filed on it. The app reads no tracker's entry without a user's
//! account, so the entry's total is taken from a site that serves the
//! entry: it holds exactly so many when the site has the last of them
//! and not the one after.
//!
//! Any source asked by tracker number can be that site. Which ones
//! are usable is for whoever calls the catalogue to say, by the list
//! of witnesses it hands over, in the order they are to be asked. No
//! source is named here.

use crate::sources::{Cx, SourceError, SourceId};

/// A source that can say whether it holds one episode of a
/// MyAnimeList entry.
#[async_trait::async_trait]
pub trait Witness: Send + Sync {
    /// Which source this is. Kept with what its answer settled.
    fn id(&self) -> SourceId;

    /// Whether the source holds episode `episode` of MyAnimeList
    /// entry `entry`, in the original audio.
    ///
    /// # Errors
    /// As the source answers any question
    /// ([`crate::sources::SourceError`]). "Not carried" and "no such
    /// episode" are answers, and are read as not holding it. A source
    /// that could not be reached, or whose answer settles nothing,
    /// did not answer, and neither did one that inferred the show's
    /// absence from the names its list holds.
    async fn holds(&self, cx: &Cx, entry: u32, episode: u32) -> Result<bool, SourceError>;
}

/// What one witness said of one episode of an entry.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Heard {
    /// It holds the episode.
    Holds,
    /// It answered, and does not hold it.
    Lacks,
    /// It did not answer.
    Silent,
}

impl Heard {
    /// What a witness's answer comes to.
    pub(super) fn of(answer: &Result<bool, SourceError>) -> Self {
        match answer {
            Ok(true) => Self::Holds,
            Ok(false) | Err(SourceError::NotCarried | SourceError::NoSuchEpisode) => Self::Lacks,
            // An inference from names is no answer to settle a
            // kept filing on.
            Err(
                SourceError::Unreachable(_) | SourceError::Inconclusive | SourceError::NothingNamed,
            ) => Self::Silent,
        }
    }
}

/// What the witnesses said of whether an entry holds exactly `sum`
/// episodes.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Total {
    /// This witness holds the entry's episode `sum` and not the one
    /// after: the entry has exactly `sum`.
    Exactly(SourceId),
    /// A witness holds the episode after `sum`: the entry has more.
    More,
    /// Every witness answered, and none holds the entry that far.
    /// Nothing confirms the total.
    Unconfirmed,
    /// Some witness did not answer and none settled it, or there was
    /// no witness to ask. Not an answer.
    Unanswered,
}

/// Ask `witnesses`, in order, whether MyAnimeList entry `entry` holds
/// exactly `sum` episodes.
///
/// A witness that does not hold episode `sum` says nothing about the
/// entry's total: it may not carry the entry at all, or not that far
/// yet. So the next is asked. The first that holds it settles the
/// question by whether it holds the one after too.
pub(super) async fn total(cx: &Cx, witnesses: &[&dyn Witness], entry: u32, sum: u32) -> Total {
    // No entry has more episodes than can be numbered, so nothing
    // can be asked after the last number, and nothing is confirmed.
    let Some(after) = sum.checked_add(1) else {
        return Total::Unconfirmed;
    };
    let mut silent = witnesses.is_empty();
    for witness in witnesses {
        match Heard::of(&witness.holds(cx, entry, sum).await) {
            Heard::Lacks => continue,
            Heard::Silent => {
                silent = true;
                continue;
            }
            Heard::Holds => {}
        }
        match Heard::of(&witness.holds(cx, entry, after).await) {
            Heard::Holds => return Total::More,
            Heard::Lacks => return Total::Exactly(witness.id()),
            Heard::Silent => silent = true,
        }
    }
    if silent {
        Total::Unanswered
    } else {
        Total::Unconfirmed
    }
}
