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

use crate::cache::{meta_cache_get, meta_cache_put, SqlitePool};
use crate::scraper::audio_track::Declared;
use crate::sources::dub::kept::{FileKey, Kept};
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

/// What judging a file served for a dub found, its master having
/// declared `declared` and its source's dub `trusted` or checked. A
/// comparison's finding is the verdict it kept, which `kept` reads; it
/// is read only for a master that declared nothing from a checked
/// source, the one case a comparison runs.
pub fn dub_found(declared: Declared, trusted: bool, kept: impl FnOnce() -> Option<Kept>) -> Dub {
    match (declared, trusted) {
        (Declared::Yes, _) => Dub::TracksWithDub,
        (Declared::No, _) => Dub::TracksNoDub,
        (Declared::Unclear, _) => Dub::Unknown,
        (Declared::Silent, true) => Dub::OnTrust,
        (Declared::Silent, false) => match kept() {
            Some(Kept::Real) => Dub::Real,
            Some(Kept::SameAsSub) => Dub::SameAsSub,
            Some(Kept::Unchecked) | None => Dub::Unknown,
        },
    }
}

/// Count for Diagnostics what judging `file` found ([`dub_found`]).
pub fn count_judged(pool: &SqlitePool, file: &FileKey<'_>, declared: Declared, trusted: bool) {
    let found = dub_found(declared, trusted, || {
        crate::sources::dub::kept::read(pool, file)
    });
    count_dub(pool, file.source, found);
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
    bump(pool, &key(DUB, id), |counts: &mut DubCounts| match found {
        Dub::TracksWithDub => &mut counts.tracks_with_dub,
        Dub::TracksNoDub => &mut counts.tracks_no_dub,
        Dub::Real => &mut counts.real,
        Dub::SameAsSub => &mut counts.same_as_sub,
        Dub::Unknown => &mut counts.unknown,
        Dub::OnTrust => &mut counts.on_trust,
    });
}

/// `id`'s dub counts: all zeros when nothing was counted, or the row
/// cannot be read.
#[must_use]
pub fn dub_kept(pool: &SqlitePool, id: SourceId) -> DubCounts {
    read(pool, &key(DUB, id))
}

/// Count one answer `id` gave a card's check.
pub fn count_card(pool: &SqlitePool, id: SourceId, said: Card) {
    bump(pool, &key(CARD, id), |counts: &mut CardCounts| match said {
        Card::Yes => &mut counts.yes,
        Card::No => &mut counts.no,
        Card::NotKnown => &mut counts.not_known,
    });
}

/// `id`'s card-check counts: all zeros when nothing was counted, or
/// the row cannot be read.
#[must_use]
pub fn cards_kept(pool: &SqlitePool, id: SourceId) -> CardCounts {
    read(pool, &key(CARD, id))
}

/// How long the counts are kept, as the length counts are.
const KEPT_SECS: u64 = 365 * 24 * 60 * 60;

/// The kinds' places under the counts' family, after the length
/// counts' bare label.
const DUB: &str = "dub:";
const CARD: &str = "card:";

/// One count at a time, so two that land together both stay.
static WRITING: std::sync::Mutex<()> = std::sync::Mutex::new(());

fn key(kind: &str, id: SourceId) -> String {
    format!(
        "{}{kind}{}",
        crate::cache::families::SOURCE_COUNT,
        id.label()
    )
}

fn read<T: for<'de> Deserialize<'de> + Default>(pool: &SqlitePool, key: &str) -> T {
    meta_cache_get(pool, key)
        .ok()
        .flatten()
        .and_then(|body| serde_json::from_str(&body).ok())
        .unwrap_or_default()
}

/// Add one to the line `line` picks of the counts at `key`.
fn bump<T>(pool: &SqlitePool, key: &str, line: impl FnOnce(&mut T) -> &mut u64)
where
    T: for<'de> Deserialize<'de> + Serialize + Default,
{
    let _turn = WRITING
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    let mut counts: T = read(pool, key);
    let one = line(&mut counts);
    *one = one.saturating_add(1);
    let written = serde_json::to_string(&counts)
        .ok()
        .is_some_and(|body| meta_cache_put(pool, key, &body, KEPT_SECS).is_ok());
    if !written {
        tracing::debug!(key, "sources: a check count not kept");
    }
}

#[cfg(test)]
#[path = "verdicts_test.rs"]
mod tests;
