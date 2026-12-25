//! Where a show's episodes sit on its MyAnimeList entry, and what
//! Kitsu says of each episode: the part of a [`ShowQuery`] a source
//! asked by tracker number reads to turn "episode 3 of this show"
//! into "episode 3 of that entry", or into no request at all.
//!
//! Kitsu and MyAnimeList do not always cut a show the same way.
//! MyAnimeList files Attack on Titan's Final Chapters as one entry of
//! two episodes, and Kitsu lists two entries of one episode each, both
//! mapped to it. So the second Kitsu entry's episode 1 is the
//! MyAnimeList entry's episode 2, and a source asked by that entry's
//! number has to be asked for 2. [`Filing`] is that answer, read once
//! for the show by the catalogue's own code and handed to every
//! source alike. No source works it out for itself.
//!
//! Four things a source must tell apart, and [`ShowQuery::numbered`]
//! is where it reads them: the episode has an address on the entry;
//! the show is asked by number and this episode is not one of its;
//! the show has no address at all (no MyAnimeList number, or a
//! filing nothing explains), which is an answer; or nothing was
//! read, which is not.

use std::num::NonZeroU32;

use super::ShowQuery;

/// Where a show's episodes sit on its MyAnimeList entry.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Filing {
    /// Not read: nothing asked the catalogue, or a read it needs did
    /// not answer. Nothing is known either way, and nothing was kept.
    Unread,
    /// The show has no MyAnimeList number. Read, and answered: not an
    /// error, and not a reason to ask again soon.
    NoEntry,
    /// The entry is the show's alone, and the show's episodes are the
    /// entry's, number for number. How far the entry goes is for each
    /// source to say: a Kitsu show can run past its first entry's
    /// last episode.
    Alone,
    /// Other Kitsu entries are filed on the same entry, and together
    /// they account for it. This show's episodes `1..=count` are the
    /// entry's `lead + 1..=lead + count`: `lead` episodes of the
    /// entries that aired before it come first.
    Shared {
        /// How many of the entry's episodes come before this show's
        /// first.
        lead: u32,
        /// How many of the entry's episodes are this show's.
        count: u32,
    },
    /// The show has a MyAnimeList number, other Kitsu entries are
    /// filed on the same entry, and nothing explains how they share
    /// it. Asking the entry by number could play another show's
    /// episode, so it is not asked.
    Unexplained,
}

/// What asking a source by tracker number for one episode comes to.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Numbered {
    /// The episode is this episode of this MyAnimeList entry.
    At {
        /// The MyAnimeList entry.
        entry: u32,
        /// The episode as the entry numbers it.
        episode: u32,
    },
    /// The show is asked by number and this episode is not one of
    /// its: it is outside the part of a shared entry that is the
    /// show's, it is episode zero, or its number on the entry is
    /// past what a number can hold. The show may well be carried, so
    /// a source answers [`super::SourceError::NoSuchEpisode`] without
    /// a request.
    NoSuchEpisode,
    /// The show has no address by number: it has no MyAnimeList
    /// number, or its filing is not explained. A source answers
    /// [`super::SourceError::NotCarried`] without a request.
    Nowhere,
    /// Not known: the catalogue's read did not answer. A source
    /// answers [`super::SourceError::Inconclusive`] without a
    /// request, since "not carried" would be a claim nobody checked.
    Unread,
}

/// What Kitsu says of one episode, beyond that it exists.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct EpisodeFacts {
    /// The episode's number in the show, from 1.
    pub number: u32,
    /// The episode's length in minutes. `None` when Kitsu gives none,
    /// which is not a length of zero: nothing can be checked against
    /// it.
    pub length_minutes: Option<NonZeroU32>,
    /// The day the episode aired, or is to air, as days since
    /// 1970-01-01. Kitsu gives a date with no time and no zone.
    /// `None` when it gives none, or one that names no real day.
    pub aired_on: Option<i64>,
}

impl ShowQuery {
    /// Where the show's episode `episode` is asked for on a source
    /// addressed by tracker number.
    #[must_use]
    pub fn numbered(&self, episode: u32) -> Numbered {
        // The show's answer comes before the episode's: a show that
        // is not asked by number says so for every episode.
        let (entry, at) = match (self.filing, self.mal_id) {
            (Filing::Unread, _) => return Numbered::Unread,
            (Filing::Alone, Some(entry)) => (entry, Some(episode)),
            (Filing::Shared { lead, count }, Some(entry)) => (
                entry,
                (episode <= count)
                    .then(|| lead.checked_add(episode))
                    .flatten(),
            ),
            (Filing::NoEntry | Filing::Unexplained, _) | (_, None) => return Numbered::Nowhere,
        };
        match at {
            Some(at) if episode >= 1 => Numbered::At { entry, episode: at },
            _ => Numbered::NoSuchEpisode,
        }
    }

    /// The show's own number for its MyAnimeList entry's episode
    /// `entry_episode`: what turns how far a source goes on the entry
    /// back into how far it goes for the show. `None` when that
    /// episode is not the show's, or the show is not asked by number.
    #[must_use]
    pub fn number_of(&self, entry_episode: u32) -> Option<u32> {
        self.mal_id?;
        let own = match self.filing {
            Filing::Alone => entry_episode,
            Filing::Shared { lead, count } => entry_episode
                .checked_sub(lead)
                .filter(|own| *own <= count)?,
            _ => return None,
        };
        (own >= 1).then_some(own)
    }

    /// What Kitsu says of the show's episode `episode`, when its
    /// record is at hand.
    #[must_use]
    pub fn facts(&self, episode: u32) -> Option<&EpisodeFacts> {
        self.episodes.iter().find(|facts| facts.number == episode)
    }

    /// Kitsu's length for the show's episode `episode`, in minutes.
    /// `None` when its record is not at hand or carries no length:
    /// either way there is nothing to check a file against.
    #[must_use]
    pub fn length_minutes(&self, episode: u32) -> Option<NonZeroU32> {
        self.facts(episode)?.length_minutes
    }
}

#[cfg(test)]
#[path = "numbering_test.rs"]
mod tests;

#[cfg(test)]
#[path = "numbering_prop_test.rs"]
mod prop_tests;
