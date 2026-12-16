//! A hole read across every place a source numbers a show from
//! ([`super`]). Split from the notes so each file stays inside the
//! complexity ratchet's per-file bar.

use super::{Notes, ShowScope, SqlitePool};

/// Whether `scope`'s source still has nothing for `episode` at `now`,
/// as it noted from any place it numbers the show from: what a page
/// that knows no place reads of a hole.
#[must_use]
pub fn not_there_anywhere(
    pool: &SqlitePool,
    scope: &ShowScope<'_>,
    episode: u32,
    now: u64,
) -> bool {
    anywhere(pool, scope, episode)
        .iter()
        .any(|notes| notes.not_there(now))
}

/// What `scope`'s source noted of `episode` from every place it
/// numbers the show from: what a page that knows no place reads. A row
/// past its lifetime, which a play no longer reads, or one that cannot
/// be read, is left out.
#[must_use]
pub fn anywhere(pool: &SqlitePool, scope: &ShowScope<'_>, episode: u32) -> Vec<Notes> {
    let prefix = format!(
        "{}{}:{}:",
        crate::cache::families::SOURCE_NOTE,
        scope.source.label(),
        scope.audio.mode()
    );
    let (tail, ending) = (format!(":{}", scope.kitsu_id), format!("e{episode}"));
    crate::cache::meta_cache_list_prefix(pool, &prefix)
        .unwrap_or_default()
        .into_iter()
        .filter(|(key, _)| {
            key[prefix.len()..]
                .strip_suffix(&tail)
                .is_some_and(|within| within.ends_with(&ending))
        })
        .filter_map(|(_, body)| serde_json::from_str::<Notes>(&body).ok())
        .collect()
}
