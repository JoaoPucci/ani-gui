//! Video sources: the places an episode's stream comes from, as one
//! kind of thing.
//!
//! A source is one site the app can ask for video. Every source says
//! the same things about itself in a [`Descriptor`]: a stable id, its
//! name, the sites it is asked at, how a show is addressed on it, what
//! it brings beyond numbered episodes, and what it is trusted for
//! ([`trusts`]). And every source answers the same three questions
//! behind the [`Source`] trait: whether it carries a show, how far it
//! goes, and what one episode resolves to ([`contract`]). The show
//! it is asked about carries where its episodes sit on its tracker
//! entry and Kitsu's facts of each ([`numbering`]), read for every
//! source alike by [`crate::foundation`].
//!
//! [`registry`] holds the sources in the one order they are asked in,
//! and is where a source's module is declared. A source's descriptor
//! is written in the source's own directory, and a source is named
//! only there, in the registry, in the trust files and under its site
//! client. `tests/arch/provider_names.sh` holds that, with a list of
//! the files that named a source before the rule, which only
//! shrinks, and says in its header what it does not cover.
//!
//! Every source implements [`Source`]: those asked by tracker number
//! through [`by_number`], and the one with a list of its own through
//! [`listing`], an adapter over the released check and resolver that
//! names no source. With the rollout switch on, the availability
//! check asks through them, and so do a play, an episode the player
//! prepares next or a page warms ahead of a click, a download, the
//! external player and Syncplay when they name a Kitsu entry, a
//! guessed Continue card's guess included ([`crate::offer`]); the
//! source that brings the quiet settle of such a card reads beside its
//! play ([`registry::guess`]). With the switch off, and for a play
//! naming no Kitsu entry with it on, the resolver's walks go through
//! [`crate::scraper::provider::Provider`] and
//! [`crate::provider_set::ProviderSet`] as the released app's do.

pub mod by_number;
pub mod contract;
pub mod counts;
pub mod dub;
pub mod facts;
pub mod health;
pub mod joins;
pub mod kept_revision;
pub mod listed;
pub mod listing;
pub mod measure;
pub mod notes;
pub mod numbering;
pub mod registry;
pub mod switches;
pub mod trusts;
pub mod unasked;
pub mod verdicts;

pub use contract::{
    Audio, Budget, Captioned, Captions, Ceiling, CopyServed, Cx, EpisodeAsk, KeptPlayable, Passed,
    RequestClass, ResolvedStream, Served, ShowQuery, SiteAccess, Source, SourceError,
    SubtitleTrack, Survey, Version,
};
pub use numbering::{EpisodeFacts, Filing, Numbered};
pub use registry::SourceId;
pub use trusts::{Evidence, Trust, Trusts};

/// What a source says about itself. One per source, written out in
/// full where the source is declared.
#[derive(Debug, PartialEq, Eq)]
pub struct Descriptor {
    /// The source's stable id. The registry gives each its label.
    pub id: SourceId,
    /// The source's name as a person reads it. A brand, never
    /// translated.
    pub name: &'static str,
    /// The sites the source's own requests start at, as hosts. Not
    /// every host a play then reaches: a stream's delivery network,
    /// and a video host another source's list points at, are not
    /// written here.
    pub sites: &'static [&'static str],
    /// How a show is addressed on the source.
    pub addressing: Addressing,
    /// What the source brings.
    pub brings: Brings,
    /// What the source is trusted for. No default: every check is
    /// chosen and its evidence written out.
    pub trusts: Trusts,
}

impl Descriptor {
    /// Whether the source is put `show` at all
    /// ([`Addressing::addresses`]).
    #[must_use]
    pub fn addresses(&self, show: &ShowQuery) -> bool {
        self.addressing.addresses(show)
    }
}

/// How a show is addressed on a source.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Addressing {
    /// By the show's MyAnimeList number and an episode number, with no
    /// list of shows to look the show up in.
    ByTrackerNumber,
    /// Through the source's own list of shows, where the show has to
    /// be found first.
    ByOwnListing,
}

impl Addressing {
    /// Whether a source addressed this way is put `show`. A source
    /// asked by tracker number has nothing to ask with when the show
    /// is known to have no MyAnimeList number, and answers
    /// [`SourceError::NotCarried`] without a request. A show whose
    /// number was not read ([`Filing::Unread`]) is not that: it is
    /// still put to the source, which reads in
    /// [`ShowQuery::numbered`] that nothing is known and answers
    /// [`SourceError::Inconclusive`]. A source with a list of its own
    /// can look any show up.
    #[must_use]
    pub const fn addresses(self, show: &ShowQuery) -> bool {
        match self {
            Self::ByTrackerNumber => show.mal_id.is_some() || matches!(show.filing, Filing::Unread),
            Self::ByOwnListing => true,
        }
    }
}

/// What a source brings. Every field is written where the source is
/// declared.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Brings {
    /// Numbered episodes.
    pub episodes: bool,
    /// Dubbed audio.
    pub dub: bool,
    /// What a show has beside its numbered episodes, under the label
    /// that tells it apart: a recap filed as 12.5, an extra episode.
    pub extras: bool,
    /// More than one copy of a show, each told apart from the others.
    pub versions: bool,
    /// Shows that have no MyAnimeList number.
    pub unmapped_shows: bool,
    /// Subtitles, served with the file.
    pub subtitles: bool,
    /// The reading that settles whether a show found by its title is
    /// the one a history row meant, without asking the viewer.
    pub guess_settle: bool,
}

#[cfg(test)]
#[path = "addressing_test.rs"]
mod tests;

#[cfg(test)]
#[path = "addressing_prop_test.rs"]
mod prop_tests;
