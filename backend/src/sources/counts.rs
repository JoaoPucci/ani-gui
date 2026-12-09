//! What the length check of plays found, counted per source for
//! Diagnostics: how often a source's file was near Kitsu's length, how
//! often it was far and another source confirmed it, how often it was
//! far and lost to another source's file, how often it was far with
//! nobody left to ask, and how often Kitsu had no length to check it
//! against. Written only in the video sources' mode.

use serde::{Deserialize, Serialize};

use crate::cache::SqlitePool;
use crate::sources::SourceId;

/// What one length check found of a source's file.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Length {
    /// Near Kitsu's length: it played, and nobody else was asked.
    Near,
    /// Far, and another source's file was the same length: it played.
    FarConfirmed,
    /// Far, and another source's file was near: that one played, and
    /// this one was noted as the wrong file.
    FarLost,
    /// Far, with nobody left to ask: it played, and nothing was noted.
    FarAlone,
    /// Kitsu had no length for the episode: it played unchecked.
    NoKitsuLength,
}

/// A source's length counts.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct LengthCounts {
    /// [`Length::Near`].
    #[serde(default)]
    pub near: u64,
    /// [`Length::FarConfirmed`].
    #[serde(default)]
    pub far_confirmed: u64,
    /// [`Length::FarLost`].
    #[serde(default)]
    pub far_lost: u64,
    /// [`Length::FarAlone`].
    #[serde(default)]
    pub far_alone: u64,
    /// [`Length::NoKitsuLength`].
    #[serde(default)]
    pub no_kitsu_length: u64,
}

/// Count one length check of `id`'s file that found `found`.
pub fn count(pool: &SqlitePool, id: SourceId, found: Length) {
    let _ = (pool, id, found);
}

/// `id`'s length counts. Nothing counted, or a row that cannot be
/// read, is all zeros.
#[must_use]
pub fn kept(pool: &SqlitePool, id: SourceId) -> LengthCounts {
    let _ = (pool, id);
    LengthCounts::default()
}

#[cfg(test)]
#[path = "counts_test.rs"]
mod tests;
