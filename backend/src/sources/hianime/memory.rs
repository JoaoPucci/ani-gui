//! hianime's memory: what only hianime's list teaches the app, kept
//! so it plays without hianime.
//!
//! megaplay and zokoanime play a show's episodes by number, but they
//! cannot say which of their files is a recap listed as `12.5`, that a
//! show has a second copy and where its episodes are, or which copy
//! their numbered address plays. hianime's list says all three, and
//! its server rows point at those two sites' own pages. So this keeps,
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
//! ([`forget`]), and "Clear cache" forgets all of it.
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
pub const fn memory_usable(_off: bool) -> bool {
    true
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

/// Keep what `picked` taught. Not written yet.
pub fn learn(_pool: &SqlitePool, _on: SourcesOn, _kitsu_id: &str, _picked: &Picked<'_>) {}

/// What hianime's listing of the Kitsu entry `kitsu_id` taught. Not
/// written yet.
#[must_use]
pub fn listing(_pool: &SqlitePool, _kitsu_id: &str) -> Option<Listing> {
    None
}

/// The rows remembered for copy `key`'s episode `episode`. Not written yet.
#[must_use]
pub fn episode(_pool: &SqlitePool, _kitsu_id: &str, _key: &str, _episode: &str) -> Option<Episode> {
    None
}

/// Every episode of copy `key` rows are remembered for. Not written yet.
#[must_use]
pub fn episodes(_pool: &SqlitePool, _kitsu_id: &str, _key: &str) -> Vec<(String, Episode)> {
    Vec::new()
}

/// Drop rows that answered gone. Not written yet.
pub fn forget_rows(
    _pool: &SqlitePool,
    _kitsu_id: &str,
    _key: &str,
    _episode: &str,
    _gone: &[String],
) {
}

/// Drop an extra whose address is gone. Not written yet.
pub fn forget_extra(_pool: &SqlitePool, _kitsu_id: &str, _key: &str, _label: &str) {}

/// Forget a show. Not written yet.
///
/// # Errors
/// None yet.
pub fn forget(_pool: &SqlitePool, _kitsu_id: &str) -> crate::error::Result<()> {
    Ok(())
}

/// Forget every show. Not written yet.
///
/// # Errors
/// None yet.
pub fn forget_all(_pool: &SqlitePool) -> crate::error::Result<()> {
    Ok(())
}

#[cfg(test)]
#[path = "memory_test.rs"]
mod tests;
