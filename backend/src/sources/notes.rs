//! Episode notes: what a source was seen doing with one episode.
//!
//! One row per source, show, audio and episode ([`ShowScope`]), the
//! episode numbered from where the source numbers the show: a source
//! asked by number keeps its notes at the show's place on its
//! MyAnimeList entry, and a source with a list of its own at the show.
//! A row holds what that source was seen doing and nothing of another
//! source's: the source writes it as it walks, and a play writes it of
//! the source it asked. That the source answered it has nothing for
//! the episode, and when ([`note_not_there_at`]), answers for an hour
//! ([`Notes::not_there`]), long enough that a second ask of the
//! episode within it does not reach the site, and short enough that
//! an episode a site adds is seen the same day.
//!
//! Three more kinds are noted of a file a play was served
//! ([`Spot`] says where a source keeps them): its length as measured
//! ([`note_length`]), the languages of the subtitles served with it
//! ([`note_subtitles`], which answer for [`SUBTITLES_SECS`]), and that
//! the file was found to be the wrong one ([`note_bad`], which answers
//! for [`BAD_SECS`]; it drops the noted length, so the file is measured
//! again when it is judged afresh). Each is a field
//! of the one row, and writing one keeps the others.
//!
//! The kinds still to come (a dub verdict, an episode inside the
//! previous one's file) are fields still to be added to [`Notes`]. A
//! field read with a default takes them without a new family, so none
//! is declared before it has a writer.

use serde::{Deserialize, Serialize};

use crate::cache::{meta_cache_delete, meta_cache_get, meta_cache_put, SqlitePool};
use crate::sources::facts::ShowScope;

/// How long "not there" answers before the source is asked again.
pub const NOT_THERE_SECS: u64 = crate::sources::by_number::reach::REASK_SECS;

/// How long a note row is kept: as long as the longest-lived kind of
/// note is to last.
const KEPT_SECS: u64 = 30 * 24 * 60 * 60;

/// How long a file found to be the wrong one is kept from plays:
/// thirty days, after which it is judged afresh. A choice, not a
/// measurement.
pub const BAD_SECS: u64 = 30 * 24 * 60 * 60;

/// How long the subtitle languages a file was served with answer for
/// it: a week. A choice, not a measurement: long enough that a source
/// whose list lacks the viewer's language is not asked again on every
/// play, short enough that a list the source fills in is seen.
pub const SUBTITLES_SECS: u64 = 7 * 24 * 60 * 60;

/// What a source noted of one episode.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Notes {
    /// When the source last answered that it has nothing for the
    /// episode, in seconds since 1970-01-01.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub not_there_at: Option<u64>,
    /// The length of the source's file for the episode, in whole
    /// seconds, as measured from its playlist.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub length_secs: Option<u32>,
    /// When the source's file for the episode was found to be the
    /// wrong one, in seconds since 1970-01-01.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub bad_at: Option<u64>,
    /// The languages of the subtitles the source served with its file,
    /// in the order it listed them, and when.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub subtitles: Option<(Vec<String>, u64)>,
}

impl Notes {
    /// Whether "not there" still answers at `now`.
    #[must_use]
    pub fn not_there(&self, now: u64) -> bool {
        self.not_there_at
            .is_some_and(|at| at <= now && now - at < NOT_THERE_SECS)
    }

    /// Whether the source's file is still known to be the wrong one at
    /// `now`.
    #[must_use]
    pub fn bad(&self, now: u64) -> bool {
        self.bad_at
            .is_some_and(|at| at <= now && now - at < BAD_SECS)
    }

    /// The subtitle languages the source's file was served with, while
    /// they still answer at `now`.
    #[must_use]
    pub fn subtitles(&self, now: u64) -> Option<&[String]> {
        self.subtitles
            .as_ref()
            .filter(|(_, at)| *at <= now && now - at < SUBTITLES_SECS)
            .map(|(languages, _)| languages.as_slice())
    }

    /// The measured length of the source's file, in seconds.
    #[must_use]
    pub fn length(&self) -> Option<f64> {
        self.length_secs.map(f64::from)
    }
}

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

/// The key of a note row: the episode within `at`, where a source
/// numbers the show from (empty for a source whose numbering is the
/// show's own).
fn key(scope: &ShowScope<'_>, at: &str, episode: u32) -> String {
    format!(
        "{}{}",
        crate::cache::families::SOURCE_NOTE,
        scope.named_with(&format!("{at}e{episode}"))
    )
}

/// What `scope`'s source noted of `episode`. Nothing noted, or a row
/// that cannot be read, is no note.
#[must_use]
#[cfg(test)]
pub fn kept(pool: &SqlitePool, scope: &ShowScope<'_>, episode: u32) -> Notes {
    kept_at(pool, scope, "", episode)
}

/// What `scope`'s source noted of `episode`, numbered from `at`
/// ([`key`]).
#[must_use]
pub fn kept_at(pool: &SqlitePool, scope: &ShowScope<'_>, at: &str, episode: u32) -> Notes {
    read_key(pool, &key(scope, at, episode))
}

fn read_key(pool: &SqlitePool, key: &str) -> Notes {
    meta_cache_get(pool, key)
        .ok()
        .flatten()
        .and_then(|body| serde_json::from_str(&body).ok())
        .unwrap_or_default()
}

/// One read and write of a note row at a time in this process, so two
/// notes of one episode written together are both kept.
static WRITING: std::sync::Mutex<()> = std::sync::Mutex::new(());

/// Change the row at `key` by `edit`, keeping what else it holds. A
/// row left with nothing in it is dropped.
fn change(
    pool: &SqlitePool,
    key: &str,
    source: crate::sources::SourceId,
    edit: impl FnOnce(&mut Notes),
) {
    let _turn = WRITING
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    let was = read_key(pool, key);
    let mut notes = was.clone();
    edit(&mut notes);
    if notes == was {
        return;
    }
    if notes == Notes::default() {
        if meta_cache_delete(pool, key).is_err() {
            tracing::debug!(source = source.label(), "sources: a note not dropped");
        }
        return;
    }
    keep(pool, key, source, &notes);
}

/// Note that `scope`'s source has nothing for `episode`, as of `now`,
/// numbered as the show is, keeping what else was noted. Test-only:
/// every source that notes numbers from a place
/// ([`note_not_there_at`]).
#[cfg(test)]
pub fn note_not_there(pool: &SqlitePool, scope: &ShowScope<'_>, episode: u32, now: u64) {
    note_not_there_at(pool, scope, "", episode, now);
}

/// Note that `scope`'s source has nothing for `episode`, numbered
/// from `at` ([`key`]), as of `now`.
pub fn note_not_there_at(
    pool: &SqlitePool,
    scope: &ShowScope<'_>,
    at: &str,
    episode: u32,
    now: u64,
) {
    change(pool, &key(scope, at, episode), scope.source, |notes| {
        notes.not_there_at = Some(now);
    });
}

/// Note that `scope`'s source has `episode`: a "not there" goes, and
/// what else was noted stays. A row left with nothing in it goes.
/// Nothing is written when nothing was noted.
#[cfg(test)]
pub fn note_there(pool: &SqlitePool, scope: &ShowScope<'_>, episode: u32) {
    note_there_at(pool, scope, "", episode);
}

/// Note that `scope`'s source has `episode`, numbered from `at`
/// ([`key`]): a "not there" goes, and what else was noted stays.
pub fn note_there_at(pool: &SqlitePool, scope: &ShowScope<'_>, at: &str, episode: u32) {
    change(pool, &key(scope, at, episode), scope.source, |notes| {
        notes.not_there_at = None;
    });
}

fn keep(pool: &SqlitePool, key: &str, source: crate::sources::SourceId, notes: &Notes) {
    let written = serde_json::to_string(notes)
        .ok()
        .is_some_and(|body| meta_cache_put(pool, key, &body, KEPT_SECS).is_ok());
    if !written {
        tracing::debug!(source = source.label(), "sources: a note not kept");
    }
}

#[cfg(test)]
#[path = "notes_test.rs"]
mod tests;

#[cfg(test)]
#[path = "notes_spot_test.rs"]
mod spot_tests;

#[cfg(test)]
#[path = "notes_prop_test.rs"]
mod prop_tests;
