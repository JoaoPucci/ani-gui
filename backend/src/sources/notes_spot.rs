//! The notes a play leaves of the source it asked, at the [`Spot`]
//! the source says it keeps them: split from the notes themselves so
//! each file stays inside the complexity ratchet's per-file bar.

use super::{change, key, read_key, Notes};
use crate::cache::SqlitePool;
use crate::sources::facts::ShowScope;

/// Where one source keeps its notes of one episode of one show in one
/// audio: the source, the show by its Kitsu id, the audio, where the
/// source numbers the show from (empty for a source whose numbering
/// is the show's own) and the episode.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Spot {
    /// The source.
    pub source: crate::sources::SourceId,
    /// The show, by its Kitsu id.
    pub kitsu_id: String,
    /// The audio.
    pub audio: crate::sources::Audio,
    /// Where the source numbers the show from.
    pub at: String,
    /// The episode, as the source numbers it from there.
    pub episode: u32,
}

impl Spot {
    fn key(&self) -> String {
        key(
            &ShowScope::new(self.source, &self.kitsu_id, self.audio),
            &self.at,
            self.episode,
        )
    }
}

/// What the source noted at `spot`.
#[must_use]
pub fn read(pool: &SqlitePool, spot: &Spot) -> Notes {
    read_key(pool, &spot.key())
}

/// Note at `spot` that the source has the episode: its "not there"
/// goes, and what else was noted stays.
pub fn note_there_spot(pool: &SqlitePool, spot: &Spot) {
    change(pool, &spot.key(), spot.source, |notes| {
        notes.not_there_at = None;
    });
}

/// Note at `spot` that the source has nothing for the episode, as of
/// `now`, keeping the rest of what was noted.
pub fn note_not_there_spot(pool: &SqlitePool, spot: &Spot, now: u64) {
    change(pool, &spot.key(), spot.source, |notes| {
        notes.not_there_at = Some(now);
    });
}

/// Note at `spot` the length of the source's file, `secs` seconds,
/// kept to the whole second. A length that is not a number is not
/// noted.
pub fn note_length(pool: &SqlitePool, spot: &Spot, secs: f64) {
    if !secs.is_finite() || secs < 0.0 || secs > f64::from(u32::MAX) {
        return;
    }
    // In range and finite, so the rounded value fits.
    #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
    let whole = secs.round() as u32;
    change(pool, &spot.key(), spot.source, |notes| {
        notes.length_secs = Some(whole);
    });
}

/// Note at `spot` that the source's file is the wrong one, as of
/// `now`.
pub fn note_bad(pool: &SqlitePool, spot: &Spot, now: u64) {
    change(pool, &spot.key(), spot.source, |notes| {
        notes.bad_at = Some(now);
        // Judged afresh once the note lapses: measured again, not read
        // by the length that condemned it.
        notes.length_secs = None;
    });
}

/// Note at `spot` the subtitle languages the source's file was served
/// with, as of `now`.
pub fn note_subtitles(pool: &SqlitePool, spot: &Spot, languages: Vec<String>, now: u64) {
    change(pool, &spot.key(), spot.source, |notes| {
        notes.subtitles = Some((languages, now));
    });
}
