//! What Kitsu's gone marks say past the verdict that stores them:
//! when one was written, beside the rows that name its show, and their
//! removal with the history ([`super`]).

use crate::app::AppState;
use crate::cache::meta_cache_delete;
use crate::error::Result;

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
        let standing = super::is_gone_in(pool, id);
        let written = crate::cache::meta_cache_row(pool, &super::gone_key(id));
        match (standing, written) {
            (Ok(false), _) => false,
            (Ok(true), Ok(Some(row))) => row.fetched_at >= at,
            _ => true,
        }
    })
}

/// Delete the marks of `kitsu_ids`, one past its lifetime included,
/// counting each that still stood as a change of what the steps read,
/// as a read Kitsu serves does ([`super::take_mark`]).
///
/// # Errors
/// SQLite write failures propagate.
pub(crate) fn forget(state: &AppState, kitsu_ids: &[String]) -> Result<()> {
    for id in kitsu_ids {
        let stood = super::is_gone(state, id).unwrap_or(true);
        meta_cache_delete(&state.cache_pool, &super::gone_key(id))?;
        crate::sources::kept_revision::moved_if(stood);
    }
    Ok(())
}

/// Whether any mark is kept, or the cache cannot say: what a clear of
/// the history, which deletes every mark, counts as a change of what
/// the steps read ([`super::take_mark`]).
pub(crate) fn any_mark(state: &AppState) -> bool {
    crate::cache::meta_cache_entries_prefix(&state.cache_pool, super::GONE_PREFIX)
        .map_or(true, |marks| !marks.is_empty())
}
