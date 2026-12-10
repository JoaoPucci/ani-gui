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
//! of the one row, and writing one keeps the others, but for the
//! length a wrong file's note drops.
//!
//! A file served for a dub that holds no dub is noted as a wrong file
//! is, under the dub ([`crate::sources::dub`]); what the dub check
//! found of each file is kept apart, per file
//! ([`crate::sources::dub::kept`]). That a file holds the next episode
//! too, and so that the next is inside it, is kept apart as well, per
//! show ([`crate::sources::joins`]): the pages read it for a show at
//! once, not episode by episode.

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

#[path = "notes_spot.rs"]
mod spot;
pub use spot::{note_bad, note_length, note_not_there_spot, note_subtitles, read, Spot};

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

/// Whether `scope`'s source still has nothing for `episode` at `now`,
/// as it noted from any place it numbers the show from: what a page
/// that knows no place reads of a hole.
#[must_use]
pub fn not_there_anywhere(
    pool: &SqlitePool,
    scope: &ShowScope<'_>,
    episode: u32,
    now: u64,
) -> bool {
    let prefix = format!(
        "{}{}:{}:",
        crate::cache::families::SOURCE_NOTE,
        scope.source.label(),
        scope.audio.mode()
    );
    let (tail, ending) = (format!(":{}", scope.kitsu_id), format!("e{episode}"));
    crate::cache::meta_cache_entries_prefix(pool, &prefix)
        .unwrap_or_default()
        .into_iter()
        .filter(|(key, _)| {
            key[prefix.len()..]
                .strip_suffix(&tail)
                .is_some_and(|within| within.ends_with(&ending))
        })
        .filter_map(|(_, body)| serde_json::from_str::<Notes>(&body).ok())
        .any(|notes| notes.not_there(now))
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

#[cfg(test)]
#[path = "notes_anywhere_test.rs"]
mod anywhere_tests;
