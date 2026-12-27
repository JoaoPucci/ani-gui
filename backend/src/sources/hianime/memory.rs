//! hianime's memory: what only hianime's list teaches the app, kept
//! so it plays without hianime.
//!
//! The sources asked by number play a show's episodes by number, but
//! they cannot say which of their files is a recap listed as `12.5`,
//! that a show has a second copy, or where that copy's episodes are.
//! hianime's list says all three,
//! and its server rows point at those sites' own pages. So this keeps,
//! per Kitsu entry:
//!
//! - **the listing**: each copy's key, label and title, the episode
//!   each row of its listing is and hianime's id of it, each extra's
//!   label and row, its numbering shift, and the count past which its
//!   listing was left unread, if it was; the number an earlier version
//!   gave a recap; and how the numbered copy's numbered address counts
//!   past an extra listed mid-season, on each host and in each audio a
//!   row showed it for; and when the listing was heard
//!   ([`super::memory_listing::Listing`]);
//! - **an episode's rows**: the server rows hianime listed for one
//!   episode of one copy, with the row the episode sits in. They are
//!   played as that episode only while the copy's listing gives that
//!   row that episode ([`current_episode`]); a guessed address reads
//!   them by their row alone.
//!
//! **Learned from reads hianime makes.** Only those write it:
//! the check's listing and the rows it samples for an audio, and a
//! play's listing and the rows of the episode it plays
//! ([`learn`], handed them by the walk's own sink). The one read made
//! for it is a check's ask of a first episode's rows a listing was kept
//! without ([`learn_episode`], [`crate::offer::embeds`]). Writing it takes a
//! [`SourcesOn`]: nothing on the released path has one, so with the
//! rollout switch off nothing is kept.
//!
//! **No time limit.** Nothing here expires. The listing is replaced
//! each time hianime's listing of the show is read, keeping only a
//! settled numbering past the same recap, unless that read was heard
//! wholly before the listing kept ([`Listing::over`]); an episode's
//! rows are replaced when that episode's rows are read again, by a read
//! not older than the listing kept or, from an older one, only where
//! the kept listing still gives them their row ([`Listing::takes_rows`]). A row is
//! dropped only when its own page answers that it is gone
//! ([`forget_rows`]), never for a timeout, a server error or a site
//! being down. What is kept of a show goes with the show's history
//! ([`forget`]); a show that was only checked, never played, has no
//! history row, and stays until the history is cleared ([`forget_all`])
//! or "Clear cache" forgets all of it.
//!
//! **Keyed with the picker.** What is kept was learned from the
//! listing the picker chose, and a read that picks nothing teaches
//! nothing and forgets nothing: it cannot tell a listing that is not
//! the show from a show hianime no longer lists, whose remembered rows
//! may still play. So both families' versions move with every
//! change to which listing the picker matches a title to
//! (`SOURCE_MEMORY` in `crate::cache::families`), and a listing an
//! earlier picker chose is not read.
//!
//! **Who may read it.** Only hianime ([`super::memory_play`]), and
//! only while hianime is switched on ([`memory_usable`]). Switched off,
//! it is hidden: its copies and extras leave the show's page. Switched
//! on and unreachable, it is read and played from, with no request to
//! hianime's site.

use crate::cache::{meta_cache_delete, meta_cache_get, meta_cache_put};
use crate::cache::{meta_cache_entries_prefix, SqlitePool};
use crate::commands::listing_picked::Picked;
use crate::commands::listing_tags::Hearing;
use crate::offer::SourcesOn;

use super::memory_listing::episodes_read;
pub use super::memory_listing::{Alignment, Copy, Episode, Extra, Listing, Row};

/// Whether what hianime taught may be read: whenever hianime is not
/// switched off. Unreachable is not off: a source that is down keeps
/// its memory and plays from it.
#[must_use]
pub const fn memory_usable(off: bool) -> bool {
    !off
}

/// How long a row is kept: for good. A row past this would outlive
/// the app.
const KEPT: u64 = u64::MAX;

/// Every read-then-write of a show's memory is made under this lock,
/// so two reads learning at once do not drop each other's lessons.
static WRITE: std::sync::Mutex<()> = std::sync::Mutex::new(());

fn label() -> &'static str {
    super::DESCRIPTOR.id.label()
}

fn listing_key(kitsu_id: &str) -> String {
    format!(
        "{}{}:{kitsu_id}",
        crate::cache::families::SOURCE_MEMORY,
        label()
    )
}

fn rows_prefix(kitsu_id: &str) -> String {
    format!(
        "{}{}:{kitsu_id}|",
        crate::cache::families::SOURCE_MEMORY_ROWS,
        label()
    )
}

fn rows_key(kitsu_id: &str, key: &str, episode: &str) -> String {
    format!("{}{key}|{}", rows_prefix(kitsu_id), episode.trim())
}

fn put<T: serde::Serialize>(pool: &SqlitePool, key: &str, value: &T) {
    let Ok(body) = serde_json::to_string(value) else {
        return;
    };
    if let Err(error) = meta_cache_put(pool, key, &body, KEPT) {
        tracing::warn!(?error, "hianime memory: a lesson was not kept");
    }
}

fn get<T: serde::de::DeserializeOwned>(pool: &SqlitePool, key: &str) -> Option<T> {
    meta_cache_get(pool, key)
        .ok()
        .flatten()
        .and_then(|body| serde_json::from_str(&body).ok())
}

/// Keep what `picked`, a read of hianime's listing for the Kitsu entry
/// `kitsu_id` heard as `heard` says, taught: the listing in place of
/// the one kept, unless it was heard wholly before that one
/// ([`Listing::over`]), and the rows of each episode it read rows for
/// in place of that episode's.
pub fn learn(
    pool: &SqlitePool,
    _on: SourcesOn,
    kitsu_id: &str,
    picked: &Picked<'_>,
    heard: Option<Hearing>,
) {
    if kitsu_id.is_empty() || picked.copies.is_empty() {
        return;
    }
    let _held = WRITE
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    let before = listing(pool, kitsu_id);
    // A listing heard wholly before the one kept is older: the one kept
    // stays, and of the rows read only those of an episode it still
    // gives their row are kept, and taught ([`Listing::takes_rows`]).
    let read = Listing::read(picked).over(heard, before.as_ref());
    let current = read.is_some();
    let Some(mut listing) = read.or(before) else {
        return;
    };
    for (key, label, episode) in episodes_read(picked) {
        if !listing.takes_rows(current, &key, &label, &episode) {
            continue;
        }
        let at = rows_key(kitsu_id, &key, &label);
        if episode.rows.is_empty() {
            let _ = meta_cache_delete(pool, &at);
            continue;
        }
        listing.taught(&key, &label, &episode);
        put(pool, &at, &episode);
    }
    put(pool, &listing_key(kitsu_id), &listing);
}

/// Keep `episode`, the rows an ask of copy `key`'s episode `label` of
/// the Kitsu entry `kitsu_id` read on its own, while the listing kept
/// still gives that episode the row they were read for
/// ([`Listing::takes_rows`]), and teach what they teach. Nothing is
/// kept without a listing kept, nor for rows that list nothing.
pub fn learn_episode(
    pool: &SqlitePool,
    _on: SourcesOn,
    kitsu_id: &str,
    (key, label): (&str, &str),
    episode: &Episode,
) {
    let _held = WRITE
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    let Some(mut listing) = listing(pool, kitsu_id) else {
        return;
    };
    if !listing.takes_rows(false, key, label, episode) {
        return;
    }
    listing.taught(key, label, episode);
    put(pool, &rows_key(kitsu_id, key, label), episode);
    put(pool, &listing_key(kitsu_id), &listing);
}

/// What hianime's listing of the Kitsu entry `kitsu_id` taught.
#[must_use]
pub fn listing(pool: &SqlitePool, kitsu_id: &str) -> Option<Listing> {
    get(pool, &listing_key(kitsu_id))
}

/// The rows remembered for copy `key`'s episode `episode`.
#[must_use]
pub fn episode(pool: &SqlitePool, kitsu_id: &str, key: &str, episode: &str) -> Option<Episode> {
    get(pool, &rows_key(kitsu_id, key, episode))
}

/// The rows remembered for `copy`'s episode `episode`, while the copy
/// lists that episode at the row they were read for
/// ([`Copy::lists_at`]).
#[must_use]
pub fn current_episode(
    pool: &SqlitePool,
    kitsu_id: &str,
    copy: &Copy,
    episode: &str,
) -> Option<Episode> {
    self::episode(pool, kitsu_id, &copy.key, episode)
        .filter(|kept| copy.lists_at(kept.slot, episode.trim()))
}

/// Every episode of `copy` rows are remembered for, by label, that
/// the copy lists at the row they were read for.
#[must_use]
pub fn current_episodes(pool: &SqlitePool, kitsu_id: &str, copy: &Copy) -> Vec<(String, Episode)> {
    episodes(pool, kitsu_id, &copy.key)
        .into_iter()
        .filter(|(label, kept)| copy.lists_at(kept.slot, label))
        .collect()
}

/// Every episode of copy `key` rows are remembered for, by label.
#[must_use]
pub fn episodes(pool: &SqlitePool, kitsu_id: &str, key: &str) -> Vec<(String, Episode)> {
    let prefix = format!("{}{key}|", rows_prefix(kitsu_id));
    meta_cache_entries_prefix(pool, &prefix)
        .unwrap_or_default()
        .into_iter()
        .filter_map(|(at, body)| {
            let label = at.strip_prefix(&prefix)?.to_string();
            serde_json::from_str(&body).ok().map(|e| (label, e))
        })
        .collect()
}

#[path = "memory_forget.rs"]
mod forget;
pub use forget::{forget, forget_all, forget_extra, forget_guesses, forget_rows};

#[cfg(test)]
#[path = "memory_test.rs"]
mod tests;
