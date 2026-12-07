//! Episode notes: what a source was seen doing with one episode.
//!
//! One row per source, show, audio and episode ([`ShowScope`]),
//! written only by that source. This part writes one kind of note:
//! that the source answered it has nothing for the episode, and when
//! ([`note_not_there`]). It answers for an hour ([`Notes::not_there`]),
//! long enough that a page opened twice does not ask twice, and short
//! enough that an episode a site adds is seen the same day.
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

/// The key of a note row.
fn key(scope: &ShowScope<'_>, episode: u32) -> String {
    format!(
        "{}{}",
        crate::cache::families::SOURCE_NOTE,
        scope.named_with(&format!("e{episode}"))
    )
}

/// What `scope`'s source noted of `episode`. Nothing noted, or a row
/// that cannot be read, is no note.
#[must_use]
pub fn kept(pool: &SqlitePool, scope: &ShowScope<'_>, episode: u32) -> Notes {
    meta_cache_get(pool, &key(scope, episode))
        .ok()
        .flatten()
        .and_then(|body| serde_json::from_str(&body).ok())
        .unwrap_or_default()
}

/// Note that `scope`'s source has nothing for `episode`, as of `now`.
pub fn note_not_there(pool: &SqlitePool, scope: &ShowScope<'_>, episode: u32, now: u64) {
    let notes = Notes {
        not_there_at: Some(now),
        ..kept(pool, scope, episode)
    };
    keep(pool, scope, episode, &notes);
}

/// Note that `scope`'s source has `episode`: a "not there" goes.
/// Nothing is written when nothing was noted.
pub fn note_there(pool: &SqlitePool, scope: &ShowScope<'_>, episode: u32) {
    let was = kept(pool, scope, episode);
    if was.not_there_at.is_none() {
        return;
    }
    let notes = Notes {
        not_there_at: None,
        ..was
    };
    if notes == Notes::default() {
        let _ = meta_cache_delete(pool, &key(scope, episode));
    } else {
        keep(pool, scope, episode, &notes);
    }
}

fn keep(pool: &SqlitePool, scope: &ShowScope<'_>, episode: u32, notes: &Notes) {
    let written = serde_json::to_string(notes)
        .ok()
        .is_some_and(|body| meta_cache_put(pool, &key(scope, episode), &body, KEPT_SECS).is_ok());
    if !written {
        tracing::debug!(source = scope.source.label(), "sources: a note not kept");
    }
}

#[cfg(test)]
#[path = "notes_test.rs"]
mod tests;
