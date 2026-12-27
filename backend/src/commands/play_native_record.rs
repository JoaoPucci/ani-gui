//! What a successful native resolve leaves behind.
//!
//! Two writes follow every resolve that a user asked for, and they
//! are the same writes whether the stream ends up in the embedded
//! player, in mpv, or in Syncplay. They live here so the paths
//! cannot drift: every one records the episode the play resolved to,
//! as the app numbers it, marked as such
//! ([`crate::history::HistoryEntry::own_number`]).

use crate::app::AppState;
use crate::commands::play_native_resolve::NativeResolved;
use crate::history::guard::Asked;

#[path = "play_native_record_id.rs"]
mod record_id;
pub(crate) use record_id::resolved_id;
use record_id::{add_accepted_id, judged_by_cache, recorded_id, settle_refused_id};

#[path = "play_native_record_matched.rs"]
mod matched;
pub(crate) use matched::matched_episode;

#[path = "play_native_record_watch.rs"]
mod watch;
pub(crate) use watch::{record_watch_requested_at, try_record_watch_requested_at};

/// Put a stamp an earlier version wrote with a row's former tag right,
/// and stamp the show's numbering offset, for a show the sidecar has no
/// row for ([`put_numbering`]).
///
/// The history read boundary keys on it by slug for rows from before
/// rows recorded the app's own number, which hold a provider slot.
///
/// Prefetches stamp as well: their resolve is exactly as
/// authoritative as a click's.
///
/// `asked` is the request the resolve served: a show removed from
/// history since it began is not stamped, the removal having taken its
/// numbering with the row ([`crate::history::guard`]).
pub(crate) fn stamp_numbering(state: &AppState, native: &NativeResolved, asked: Asked<'_>) {
    crate::history::guard::hold(&state.history_path, |held| {
        if !held.removed_since(asked, &native.slug) {
            // The listing is at hand: a stamp an earlier version wrote
            // with a row's former tag gets the row's tag now.
            crate::commands::numbering_offset::retag_from_resolve(state, native);
            put_numbering(state, native);
        }
    });
}

/// The offset, for a show that has none yet. Rows record the app's own
/// number now; only rows from before read through the sidecar, and the
/// offset and display stamp each of those reads through were stamped
/// when it was written, so a later resolve — a re-listing's included —
/// leaves both as they are. A display stamp is no longer written.
fn put_numbering(state: &AppState, native: &NativeResolved) {
    if !crate::commands::numbering_offset::has(state, &native.slug) {
        crate::commands::numbering_offset::put(state, &native.slug, native.numbering_offset);
    }
}

/// A fresh play's numbering, then its history row — the order a
/// handoff keeps too: the offset and any former tag are put right
/// first, whatever happens. A play overtaken by a later watch records
/// no row.
///
/// `kitsu_id` is the Kitsu id the play's resolve may record
/// ([`crate::commands::play::PlayArgs::resolve_kitsu_id`]): the row
/// carries it from this write when the cache alone accepts it
/// ([`resolved_id`]). `card` is the Continue card the play was asked
/// from ([`crate::commands::play::PlayArgs::card`]), or none.
pub(crate) fn record_fresh_watch(
    state: &AppState,
    native: &NativeResolved,
    requested: &str,
    asked: Asked<'_>,
    kitsu_id: Option<&str>,
    card: Option<&str>,
) {
    stamp_numbering(state, native, asked);
    // The card note goes with the row, in the guard's step: a write the
    // guard turns away settles none.
    write_history_then(state, native, requested, asked, kitsu_id, || {
        crate::commands::guessed_from::record(state, card, &native.slug);
    });
}

/// Stamp the watch's moment in the cache, beside the show's history
/// row — the same moment the row itself carries
/// ([`record_watch_requested_at`]).
///
/// The stamp orders Continue Watching and, when two providers have
/// each left a row for one show, picks the one to resume from. The
/// embedded player stamps on mark-watched, which the renderer sends
/// once its player opened on the play; a handoff stamps once the
/// player has started.
/// A failed write is logged and swallowed, like the row's; a row
/// that could not be written is not stamped at all. The row carries
/// the moment too, so a cache that refuses the stamp does not leave
/// the row ranked as unwatched below a sibling's older stamp.
fn stamp_watched_at(state: &AppState, show_id: &str, now_ms: i64) {
    if let Err(e) = crate::commands::kitsu::watched_at_put(state, show_id, now_ms) {
        tracing::warn!(
            show_id = %show_id,
            error = ?e,
            "watched-at stamp write failed",
        );
    }
}

/// A watch a handoff will record once its player has started: the
/// history row's three fields, from a fresh resolve or a cached one.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Watch {
    /// The show key's string.
    pub show_id: String,
    /// The provider's title for the row.
    pub title: String,
    /// The episode watched, as the app numbers it: the one the resolve
    /// matched ([`matched_episode`]) — the number the play asked for,
    /// unless that named the row by a tag it no longer carries.
    pub ep_no: String,
}

impl Watch {
    /// The watch a fresh resolve of `episode` describes.
    #[must_use]
    pub fn of(native: &NativeResolved, episode: &str) -> Self {
        Self {
            show_id: native.slug.clone(),
            title: native.title.clone(),
            ep_no: matched_episode(native, episode),
        }
    }
}

/// Record the watch.
///
/// The row records the episode the resolve matched, as the app numbers
/// it ([`matched_episode`]), marked as the app's own number, so it
/// reads back as itself whatever the provider's slots or the sidecar
/// say. A failed write is logged and swallowed: the stream is resolved
/// and the user is waiting on it.
///
/// `requested` is the episode the caller asked for, as the app numbers
/// it — what the row records when the resolve names no row.
///
/// `asked` is the play's request: a show removed from history while
/// the play resolved, or watched since it began, gets no row from it
/// ([`crate::history::guard`]).
///
/// `kitsu_id` is the Kitsu id the play may record: the row carries it
/// now when the cache alone accepts it ([`resolved_id`]), so the row
/// names its show whether or not a mark-watched follows. Otherwise the
/// row keeps the id it had, and the watch settles it.
///
/// `then` runs in the guard's step once the row is written, and only
/// then: what is settled with the row — the card note — is settled
/// only for a row the guard accepted.
pub(crate) fn write_history_then(
    state: &AppState,
    native: &NativeResolved,
    requested: &str,
    asked: Asked<'_>,
    kitsu_id: Option<&str>,
    then: impl FnOnce(),
) {
    let entry = crate::history::HistoryEntry {
        ep_no: matched_episode(native, requested),
        id: native.slug.clone(),
        title: native.title.clone(),
        // A resolve is not a watch: the row keeps the moment of the
        // watch before it, if any.
        watched_at: None,
        kitsu_id: resolved_id(state, &native.title, kitsu_id),
        own_number: true,
    };
    let wrote = crate::history::guard::hold(&state.history_path, |held| {
        if held.overtaken_since(asked, &native.slug) {
            return Ok(());
        }
        held.upsert_resolved(entry)?;
        held.played_from(&native.slug, asked.page);
        then();
        Ok::<_, crate::error::AniError>(())
    });
    if let Err(e) = wrote {
        tracing::warn!(
            title = %native.title,
            episode = %requested,
            error = ?e,
            "history write failed after native resolve",
        );
    }
}

#[cfg(test)]
#[path = "play_native_record_test.rs"]
mod tests;

#[cfg(test)]
#[path = "play_native_record_ids_test.rs"]
mod ids_tests;

#[cfg(test)]
#[path = "play_native_record_test_support.rs"]
mod test_support;
#[cfg(test)]
pub(crate) use test_support::{record_watch, write_history};
