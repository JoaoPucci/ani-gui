//! What hianime's memory forgets: an address its own page says is
//! gone, an extra or its guesses gone the same way, and everything of
//! a show, or of every show, when the history goes.

use super::{get, label, listing, listing_key, put, rows_key, rows_prefix, Episode, WRITE};
use crate::cache::{meta_cache_delete, meta_cache_delete_prefix, SqlitePool};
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

/// Drop the extra `label` from copy `key`: every address it could be
/// played at answered that it is gone, with no rows of its own that
/// play and no guess left to ask in any audio. The next listing read
/// lists it again if hianime still does.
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
/// answered gone in `mode`: it is not guessed there again, and is
/// offered there only from rows of its own, until the listing is read
/// again.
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
