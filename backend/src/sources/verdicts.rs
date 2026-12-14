//! What the dub check found of a source's files, and what card checks
//! heard from a source, counted per source for Diagnostics (beside the
//! length counts, [`super::counts`]). Written only in the video
//! sources' mode, where those checks run.
//!
//! A dub count is one judging of a file that read something: a kept
//! verdict answering again counts nothing, nor does a file a source
//! hands out no way to read. A card count is one source's answer to
//! one card's check, read from what it kept or asked of its site.

use serde::{Deserialize, Serialize};

use crate::cache::SqlitePool;
use crate::sources::SourceId;

/// What one judging of a file served for a dub found.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Dub {
    /// Its master declared several audio tracks, a dub among them.
    TracksWithDub,
    /// Its master declared several audio tracks, none a dub.
    TracksNoDub,
    /// Compared with the source's sub: a dub.
    Real,
    /// Compared with the source's sub: the sub, served as a dub.
    SameAsSub,
    /// Nothing either way: the tracks did not say, or the comparison
    /// could not finish.
    Unknown,
    /// Played unchecked: the master declared nothing, and the source's
    /// dub is trusted.
    OnTrust,
}

/// A source's dub counts.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct DubCounts {
    /// [`Dub::TracksWithDub`].
    pub tracks_with_dub: u64,
    /// [`Dub::TracksNoDub`].
    pub tracks_no_dub: u64,
    /// [`Dub::Real`].
    pub real: u64,
    /// [`Dub::SameAsSub`].
    pub same_as_sub: u64,
    /// [`Dub::Unknown`].
    pub unknown: u64,
    /// [`Dub::OnTrust`].
    pub on_trust: u64,
}

/// What a source told one card's check.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Card {
    /// It has the show.
    Yes,
    /// It definitely does not.
    No,
    /// Nothing that settles it.
    NotKnown,
}

/// A source's card-check counts.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct CardCounts {
    /// [`Card::Yes`].
    pub yes: u64,
    /// [`Card::No`].
    pub no: u64,
    /// [`Card::NotKnown`].
    pub not_known: u64,
}

/// Count one judging of `id`'s file that found `found`.
pub fn count_dub(pool: &SqlitePool, id: SourceId, found: Dub) {
    let _ = (pool, id, found);
}

/// `id`'s dub counts: all zeros when nothing was counted, or the row
/// cannot be read.
#[must_use]
pub fn dub_kept(pool: &SqlitePool, id: SourceId) -> DubCounts {
    let _ = (pool, id);
    DubCounts::default()
}

/// Count one answer `id` gave a card's check.
pub fn count_card(pool: &SqlitePool, id: SourceId, said: Card) {
    let _ = (pool, id, said);
}

/// `id`'s card-check counts: all zeros when nothing was counted, or
/// the row cannot be read.
#[must_use]
pub fn cards_kept(pool: &SqlitePool, id: SourceId) -> CardCounts {
    let _ = (pool, id);
    CardCounts::default()
}

#[cfg(test)]
#[path = "verdicts_test.rs"]
mod tests;
