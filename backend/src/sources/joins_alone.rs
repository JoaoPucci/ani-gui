//! The files a source was found to have the next episode beside: each
//! holds its own episode alone, so a play does not ask about it again
//! ([`super`]). Kept in the joins' family, in a row of their own. Split
//! from the joins so each file stays inside the complexity ratchet's
//! per-file bar.

use super::{
    meta_cache_delete, meta_cache_get, meta_cache_put, Reading, ShowScope, SqlitePool, KEPT_SECS,
    WRITING,
};

/// Whether `scope`'s source's file for `first`, as long as two
/// episodes, was found holding `first` alone: its source has the next
/// episode. Such a file is not asked about again while this is kept.
#[must_use]
pub fn held_alone(pool: &SqlitePool, scope: &ShowScope<'_>, first: u32) -> bool {
    held_alone_in(&Reading::now(pool), scope, first)
}

/// [`held_alone`], the row read as `reading` reads it, its end noted
/// in `reading` ([`crate::cache::as_of`]).
#[must_use]
pub fn held_alone_in(reading: &Reading<'_>, scope: &ShowScope<'_>, first: u32) -> bool {
    reading
        .get(&alone_key(scope))
        .and_then(|body| serde_json::from_str::<Vec<u32>>(&body).ok())
        .is_some_and(|firsts| firsts.contains(&first))
}

/// The last episode `scope`'s source's file for `first` holds, as far
/// as a play can say: a join's last, kept; else `first` itself, when
/// the play found the file near Kitsu's length of `first` (`alone`)
/// or the source was found to have the next episode beside it; else
/// nothing.
#[must_use]
pub fn reaches(pool: &SqlitePool, scope: &ShowScope<'_>, first: u32, alone: bool) -> Option<u32> {
    super::covers(pool, scope, first)
        .or_else(|| (alone || held_alone(pool, scope, first)).then_some(first))
}

/// Keep that `scope`'s source's file for `first` holds `first` alone.
pub fn note_alone(pool: &SqlitePool, scope: &ShowScope<'_>, first: u32) {
    change_alone(pool, scope, |firsts| {
        if !firsts.contains(&first) {
            firsts.push(first);
            firsts.sort_unstable();
        }
    });
}

/// The files of `scope`'s source found holding their episode alone,
/// by first episode: a row of their own beside the joins, in the same
/// family.
fn alone_key(scope: &ShowScope<'_>) -> String {
    format!(
        "{}{}",
        crate::cache::families::SOURCE_JOINED,
        scope.named_with("alone")
    )
}

fn alone(pool: &SqlitePool, scope: &ShowScope<'_>) -> Vec<u32> {
    meta_cache_get(pool, &alone_key(scope))
        .ok()
        .flatten()
        .and_then(|body| serde_json::from_str(&body).ok())
        .unwrap_or_default()
}

pub(super) fn change_alone(
    pool: &SqlitePool,
    scope: &ShowScope<'_>,
    edit: impl FnOnce(&mut Vec<u32>),
) {
    let _turn = WRITING
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    let was = alone(pool, scope);
    let mut firsts = was.clone();
    edit(&mut firsts);
    if firsts == was {
        return;
    }
    let key = alone_key(scope);
    let written = if firsts.is_empty() {
        meta_cache_delete(pool, &key).is_ok()
    } else {
        serde_json::to_string(&firsts)
            .ok()
            .is_some_and(|body| meta_cache_put(pool, &key, &body, KEPT_SECS).is_ok())
    };
    if !written {
        tracing::debug!(
            source = scope.source.label(),
            "sources: a file alone not kept"
        );
    }
    // Counted once written, so no response says the new count while
    // the old row is still read.
    crate::sources::kept_revision::moved();
}
