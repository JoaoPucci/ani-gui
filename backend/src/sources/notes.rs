//! Episode notes: what a source was seen doing with one episode.
//!
//! One row per source, show, audio and episode ([`ShowScope`]), the
//! episode numbered from where the source numbers the show: a source
//! asked by number keeps its notes at the show's place on its
//! MyAnimeList entry. Written only by that source. This part writes
//! one kind of note: that the source answered it has nothing for the
//! episode, and when ([`note_not_there_at`]). It answers for an hour
//! ([`Notes::not_there`]), long enough that a second ask of the
//! episode within it does not reach the site, and short enough that
//! an episode a site adds is seen the same day.
//!
//! The kinds later parts write (a measured length, the subtitle
//! languages, a file found to be bad, a dub verdict, an episode
//! inside the previous one's file) are fields still to be added to
//! [`Notes`]. A field read with a default takes them without a new
//! family, so none is declared before it has a writer.

use serde::{Deserialize, Serialize};

use crate::cache::{meta_cache_delete, meta_cache_get, meta_cache_put, SqlitePool};
use crate::sources::facts::ShowScope;

/// How long "not there" answers before the source is asked again.
pub const NOT_THERE_SECS: u64 = crate::sources::by_number::reach::REASK_SECS;

/// How long a note row is kept: as long as the longest-lived kind of
/// note is to last.
const KEPT_SECS: u64 = 30 * 24 * 60 * 60;

/// What a source noted of one episode.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Notes {
    /// When the source last answered that it has nothing for the
    /// episode, in seconds since 1970-01-01.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub not_there_at: Option<u64>,
}

impl Notes {
    /// Whether "not there" still answers at `now`.
    #[must_use]
    pub fn not_there(&self, now: u64) -> bool {
        self.not_there_at
            .is_some_and(|at| at <= now && now - at < NOT_THERE_SECS)
    }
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
    meta_cache_get(pool, &key(scope, at, episode))
        .ok()
        .flatten()
        .and_then(|body| serde_json::from_str(&body).ok())
        .unwrap_or_default()
}

/// Note that `scope`'s source has nothing for `episode`, as of `now`,
/// numbered as the show is. "Not there" is the only kind of note a
/// row holds today, so the note is the row. Test-only: every source
/// that notes today numbers from a place ([`note_not_there_at`]).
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
    let notes = Notes {
        not_there_at: Some(now),
    };
    keep(pool, &key(scope, at, episode), scope, &notes);
}

/// Note that `scope`'s source has `episode`: a "not there" goes, and
/// with it the row, which holds nothing else. Nothing is written when
/// nothing was noted.
#[cfg(test)]
pub fn note_there(pool: &SqlitePool, scope: &ShowScope<'_>, episode: u32) {
    note_there_at(pool, scope, "", episode);
}

/// Note that `scope`'s source has `episode`, numbered from `at`
/// ([`key`]): a "not there" goes, and with it the row.
pub fn note_there_at(pool: &SqlitePool, scope: &ShowScope<'_>, at: &str, episode: u32) {
    if kept_at(pool, scope, at, episode).not_there_at.is_some()
        && meta_cache_delete(pool, &key(scope, at, episode)).is_err()
    {
        tracing::debug!(source = scope.source.label(), "sources: a note not dropped");
    }
}

fn keep(pool: &SqlitePool, key: &str, scope: &ShowScope<'_>, notes: &Notes) {
    let written = serde_json::to_string(notes)
        .ok()
        .is_some_and(|body| meta_cache_put(pool, key, &body, KEPT_SECS).is_ok());
    if !written {
        tracing::debug!(source = scope.source.label(), "sources: a note not kept");
    }
}

#[cfg(test)]
#[path = "notes_test.rs"]
mod tests;
