//! Kitsu ids Kitsu has answered are gone. Kitsu can delete an entry,
//! and a history row that recorded its id would otherwise go on naming
//! it: the detail page's resume lookup matches a row's recorded id
//! before anything else. The mark is written by any detail fetch a
//! user action makes — never by a warm or background path — and only
//! for a 404 or 410, and takes the id's kept entry with it (the
//! cached detail row, the catalogue's own copy, the filings that
//! count it, and the pages of its episodes);
//! every other failure says nothing about the id. A later
//! fetch that succeeds clears it, as does a detail served from the
//! cache, and neither verdict outlives a newer one: a failure of a read
//! begun before Kitsu last served the id marks nothing, and a success
//! is published — its row cached, the mark taken — in one step with
//! its verdict, and not at all once a read begun after Kitsu served it
//! has been answered gone: that read then reports the id gone too. A
//! mark that cannot be taken fails the read. The step is the id's turn
//! ([`turn`]): verdicts on one id take turns, and a served verdict does
//! not wait for another id's cache read or write. A gone verdict still
//! writes under the history's guard ([`note_failure`]).
//! Removing history takes it ([`super::history_forget`]): a clear takes every mark, a delete the
//! marks of the ids the show was known by that no remaining row claims.
//! A read begun before such a removal writes no mark after it
//! ([`crate::history::guard`]); a clear after one only takes data, so
//! it needs no guard.

use crate::app::AppState;
use crate::cache::{meta_cache_delete, meta_cache_get, meta_cache_put};
use crate::error::{AniError, Result};
use crate::history::guard::Epoch;

#[path = "kitsu_gone_served.rs"]
mod served;
#[path = "kitsu_gone_turn.rs"]
mod turn;
#[cfg(test)]
pub(crate) use served::note_served_then;
pub(crate) use served::{publish_served, served_from_cache, served_now_then};

/// How long Kitsu's answer stands without another fetch of the id.
/// Long: the mark only matters while a history row names the id, and
/// a fetch that succeeds clears it whenever it lands.
const GONE_TTL_SECS: u64 = 365 * 24 * 60 * 60;

/// The key every mark starts with.
pub(crate) const GONE_PREFIX: &str = crate::cache::families::KITSU_GONE;

fn gone_key(id: &str) -> String {
    format!("{GONE_PREFIX}{id}")
}

/// Remember `id` as gone when `err` is Kitsu answering so to a read
/// begun at `begun` — unless a show known by `id` was removed from
/// history, or the history cleared, since: the removal took the id's
/// mark, and this one would bring it back. The id's cached detail row
/// goes with the mark, in the same step: a row beside the mark would
/// answer the next read as Kitsu serving the id. So does the
/// catalogue's own copy of the entry ([`crate::foundation`]), which a
/// card's check, the batch and the catalogue read a play and a page's
/// check take would otherwise go on reading the removed show's status
/// and count from. So do the filings that count the show
/// ([`crate::foundation::forget_filings`]): who is filed on an entry
/// keeps each part's count, and every part's filing there is read
/// from it. So do the pages of its episodes, which a play and a page's
/// check are handed and the steps read lengths from
/// ([`crate::foundation::forget_episode_pages`]); dropping a page is
/// counted as a change of what the steps read. A cache that cannot
/// delete the rows or store the mark leaves the id standing, the state
/// before the mark existed. Once the mark is stored the filings are
/// taken again ([`crate::foundation::forget_filings_again`]), for a
/// read that wrote one while the mark was being stored; a cache that
/// cannot take them then leaves the mark standing beside such a
/// filing for its lifetime, where a shared one is not read.
///
/// The step takes the id's turn, and writes under the history's guard
/// as well: the removal it asks about must not land between its answer
/// and the mark. A gone answer is rare, so holding the guard across its
/// writes costs the other reads little.
pub(crate) fn note_failure(state: &AppState, begun: Epoch, id: &str, err: &AniError) {
    if !err.is_not_found_shaped() {
        return;
    }
    // A mark is kept under the Kitsu id a history row could record,
    // and only for a read of exactly that id. The detail read trims
    // what it is given before asking Kitsu (`crate::kitsu_id::require`)
    // and passes the digits it asked for; a caller passing anything
    // else, a padded value included, did not ask Kitsu for those
    // digits, so its 404 says nothing about them and marks nothing.
    if crate::history::kitsu_id_in(id) != Some(id) {
        return;
    }
    let _turn = turn::take(&state.history_path, id);
    crate::history::guard::hold(&state.history_path, |held| {
        if held.kitsu_removed_since(begun, id) || held.kitsu_served_since(begun, id) {
            return;
        }
        let detail = super::kitsu::anime_detail_key(id);
        let copy = crate::foundation::entry_copy_key(id);
        let mut deleted = false;
        let mut filings = Vec::new();
        let mut pages = None;
        crate::sources::notes::writing_hold(&state.cache_pool, id, || {
            deleted = meta_cache_delete(&state.cache_pool, &detail).is_ok()
                && meta_cache_delete(&state.cache_pool, &copy).is_ok()
                && match crate::foundation::forget_filings(&state.cache_pool, id) {
                    Some(taken) => {
                        filings = taken;
                        true
                    }
                    None => false,
                };
            pages = deleted
                .then(|| crate::foundation::forget_episode_pages(&state.cache_pool, id))
                .flatten();
        });
        // The steps read Kitsu's lengths from the pages.
        crate::sources::kept_revision::moved_if(pages == Some(true));
        if pages.is_some()
            && meta_cache_put(&state.cache_pool, &gone_key(id), "1", GONE_TTL_SECS).is_ok()
        {
            // A filing written between the deletes and the mark looked
            // for no answer it could see, and one nothing explained
            // names no part for a reader to judge: take them again. A
            // cache that cannot leaves such a filing for its lifetime.
            crate::foundation::forget_filings_again(&state.cache_pool, id, &filings);
            held.kitsu_gone(id);
        }
    });
}

/// Kitsu served `id` to a read, now: the moment the read's
/// [`publish_served`] is judged by. Nothing is published yet — the
/// read still has its detail row to finish and cache.
pub(crate) fn note_fetched(state: &AppState, id: &str) -> Epoch {
    crate::history::guard::hold(&state.history_path, |held| held.kitsu_served(id))
}

/// Delete `id`'s mark when there is one, or when whether there is one
/// cannot be read. Taking it is counted as a change of what the steps
/// read: they read no page of the show's episodes while it stands
/// ([`crate::foundation::kept_length_minutes_in`]).
fn take_mark(state: &AppState, id: &str) -> Result<()> {
    if is_gone(state, id).unwrap_or(true) {
        meta_cache_delete(&state.cache_pool, &gone_key(id))?;
        crate::sources::kept_revision::moved();
    }
    Ok(())
}

/// Whether Kitsu last answered that `id` is gone.
///
/// # Errors
/// SQLite read failures propagate.
pub(crate) fn is_gone(state: &AppState, id: &str) -> Result<bool> {
    is_gone_in(&state.cache_pool, id)
}

/// [`is_gone`], read from the cache `pool`.
///
/// # Errors
/// A cache that cannot be read.
pub(crate) fn is_gone_in(pool: &crate::cache::SqlitePool, id: &str) -> Result<bool> {
    Ok(meta_cache_get(pool, &gone_key(id))?.is_some())
}

/// Whether Kitsu's standing answer that one of `ids` is gone was
/// written at or after `at`, in seconds since 1970-01-01, or the cache
/// cannot say. For a row written at `at` that names them: the row was
/// read before the answer, or written while it landed, and cannot
/// speak for it. A row a read keeps is written in or after the second
/// the read began, and the read keeps nothing when it began at or before
/// such an answer ([`crate::foundation`]), so a row written after the
/// answer's second was read after it.
pub(crate) fn marked_since<'a>(
    pool: &crate::cache::SqlitePool,
    ids: impl IntoIterator<Item = &'a str>,
    at: u64,
) -> bool {
    ids.into_iter().any(|id| {
        let standing = is_gone_in(pool, id);
        let written = crate::cache::meta_cache_row(pool, &gone_key(id));
        match (standing, written) {
            (Ok(false), _) => false,
            (Ok(true), Ok(Some(row))) => row.fetched_at >= at,
            _ => true,
        }
    })
}

/// Delete the marks of `kitsu_ids`, one past its lifetime included,
/// counting each that still stood as a change of what the steps read,
/// as a read Kitsu serves does ([`take_mark`]).
///
/// # Errors
/// SQLite write failures propagate.
pub(crate) fn forget(state: &AppState, kitsu_ids: &[String]) -> Result<()> {
    for id in kitsu_ids {
        let stood = is_gone(state, id).unwrap_or(true);
        meta_cache_delete(&state.cache_pool, &gone_key(id))?;
        crate::sources::kept_revision::moved_if(stood);
    }
    Ok(())
}

/// Whether any mark is kept, or the cache cannot say: what a clear of
/// the history, which deletes every mark, counts as a change of what
/// the steps read ([`take_mark`]).
pub(crate) fn any_mark(state: &AppState) -> bool {
    crate::cache::meta_cache_entries_prefix(&state.cache_pool, GONE_PREFIX)
        .map_or(true, |marks| !marks.is_empty())
}
