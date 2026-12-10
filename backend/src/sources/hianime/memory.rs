//! hianime's memory: what only hianime's list teaches the app, kept
//! so it plays without hianime.
//!
//! The sources asked by number play a show's episodes by number, but
//! they cannot say which of their files is a recap listed as `12.5`,
//! that a show has a second copy and where its episodes are, or which
//! copy their numbered address plays. hianime's list says all three,
//! and its server rows point at those sites' own pages. So this keeps,
//! per Kitsu entry:
//!
//! - **the listing**: each copy's key and label, each extra's label
//!   and row, which copy the numbered address plays, the audio modes
//!   each copy's rows carry, and whether the numbered address counts
//!   past an extra listed mid-season as Kitsu does
//!   ([`super::memory_listing::Listing`]);
//! - **an episode's rows**: the server rows hianime listed for one
//!   episode of one copy, with the row the episode sits in.
//!
//! **Learned for nothing.** Only reads hianime already makes write it:
//! the check's listing and the rows it samples for an audio, and a
//! play's listing and the rows of the episode it plays
//! ([`learn`], handed them by the walk's own sink). Writing it takes a
//! [`SourcesOn`]: nothing on the released path has one, so with the
//! rollout switch off nothing is kept.
//!
//! **No time limit.** Nothing here expires. The listing is replaced
//! whole each time hianime's listing of the show is read, keeping what
//! rows taught of a copy still listed under the same key; an episode's
//! rows are replaced when that episode's rows are read again. A row is
//! dropped only when its own page answers that it is gone
//! ([`forget_rows`]), never for a timeout, a server error or a site
//! being down. What is kept of a show goes with the show's history
//! ([`forget`]); a show that was only checked, never played, has no
//! history row, and stays until the history is cleared ([`forget_all`])
//! or "Clear cache" forgets all of it.
//!
//! **Who may read it.** Only hianime ([`super::memory_play`]), and
//! only while hianime is switched on ([`memory_usable`]). Switched off,
//! it is hidden: its copies and extras leave the show's page. Switched
//! on and unreachable, it is read and played from, with no request to
//! hianime's site.

use crate::cache::{meta_cache_delete, meta_cache_delete_prefix, meta_cache_get, meta_cache_put};
use crate::cache::{meta_cache_entries_prefix, SqlitePool};
use crate::commands::listing_picked::Picked;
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
/// `kitsu_id`, taught: the listing in place of the one kept, and the
/// rows of each episode it read rows for in place of that episode's.
pub fn learn(pool: &SqlitePool, _on: SourcesOn, kitsu_id: &str, picked: &Picked<'_>) {
    if kitsu_id.is_empty() || picked.copies.is_empty() {
        return;
    }
    let _held = WRITE
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    let before = listing(pool, kitsu_id);
    let mut listing = Listing::read(picked).replacing(before.as_ref());
    for (key, label, episode) in episodes_read(picked) {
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

/// Drop the rows of copy `key`'s episode `episode` whose page is one
/// of `gone`: each answered that it is gone. The episode goes when no
/// row is left.
pub fn forget_rows(pool: &SqlitePool, kitsu_id: &str, key: &str, episode: &str, gone: &[String]) {
    if gone.is_empty() {
        return;
    }
    let _held = WRITE
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    let at = rows_key(kitsu_id, key, episode);
    let Some(mut kept) = get::<Episode>(pool, &at) else {
        return;
    };
    kept.rows.retain(|row| !gone.contains(&row.embed_url));
    if kept.rows.is_empty() {
        let _ = meta_cache_delete(pool, &at);
    } else {
        put(pool, &at, &kept);
    }
}

/// Drop the extra `label` from copy `key`: the address it was played
/// at answered that it is gone. The next listing read lists it again
/// if hianime still does.
pub fn forget_extra(pool: &SqlitePool, kitsu_id: &str, key: &str, label: &str) {
    let _held = WRITE
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    let Some(mut kept) = listing(pool, kitsu_id) else {
        return;
    };
    for copy in kept.copies.iter_mut().filter(|copy| copy.key == key) {
        copy.extras.retain(|extra| extra.label != label);
    }
    put(pool, &listing_key(kitsu_id), &kept);
}

/// Note that every guessed address of extra `label` of copy `key`
/// answered gone in `mode`: it is not guessed there again, nor offered
/// there, until the listing is read again.
pub fn forget_guesses(pool: &SqlitePool, kitsu_id: &str, key: &str, label: &str, mode: &str) {
    let _held = WRITE
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    let Some(mut kept) = listing(pool, kitsu_id) else {
        return;
    };
    if !kept.guesses_gone(key, label, mode) {
        kept.gone
            .push((key.to_string(), label.to_string(), mode.to_string()));
        put(pool, &listing_key(kitsu_id), &kept);
    }
}

/// Forget everything kept of the Kitsu entry `kitsu_id`: its show's
/// history row went.
///
/// # Errors
/// Cache write failures.
pub fn forget(pool: &SqlitePool, kitsu_id: &str) -> crate::error::Result<()> {
    let _held = WRITE
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    meta_cache_delete_prefix(pool, &rows_prefix(kitsu_id))?;
    meta_cache_delete(pool, &listing_key(kitsu_id))
}

/// Forget everything kept of every show: the history was cleared.
///
/// # Errors
/// Cache write failures.
pub fn forget_all(pool: &SqlitePool) -> crate::error::Result<()> {
    let _held = WRITE
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    let own = |family: &str| format!("{family}{}:", label());
    meta_cache_delete_prefix(pool, &own(crate::cache::families::SOURCE_MEMORY_ROWS))?;
    meta_cache_delete_prefix(pool, &own(crate::cache::families::SOURCE_MEMORY))
}

#[cfg(test)]
#[path = "memory_test.rs"]
mod tests;
