//! What the file at an episode's name holds, as the download in the
//! video sources that fetched it found (a range's or a single
//! episode's): kept per file, so a later range that finds
//! the file there reports the episodes it holds as included in it
//! rather than trusting what the source now serves at that episode,
//! which was not kept. Split from [`super`] for the per-file
//! complexity bar.

use crate::app::AppState;

use super::super::download_place::EpisodePlace;

/// How long what a fetched file holds is kept: a year.
const HELD_SECS: u64 = 365 * 24 * 60 * 60;

/// The key what the file at `place` holds lives under: its folder as
/// the filesystem resolves it, and its name without an extension.
fn held_key(place: &EpisodePlace) -> String {
    let folder = std::fs::canonicalize(&place.dir)
        .unwrap_or_else(|_| place.dir.components().collect::<std::path::PathBuf>());
    format!(
        "{}{}",
        crate::cache::families::DOWNLOAD_HELD,
        folder.join(&place.stem).display()
    )
}

/// The first and last episode the file a download fetched to `place`
/// holds, when it was kept as holding more than its own.
pub(super) fn held_at(state: &AppState, place: &EpisodePlace) -> Option<(u32, u32)> {
    let body = crate::cache::meta_cache_get(&state.cache_pool, &held_key(place))
        .ok()
        .flatten()?;
    let (first, last) = body.split_once(' ')?;
    Some((first.parse().ok()?, last.parse().ok()?))
}

/// Keep what the file just fetched to `place` holds: `holding` when it
/// holds more than its own episode, and nothing otherwise, which
/// forgets what a file fetched there before held.
pub(super) fn keep_held(state: &AppState, place: &EpisodePlace, holding: Option<(u32, u32)>) {
    let key = held_key(place);
    let kept = match holding {
        Some((first, last)) => crate::cache::meta_cache_put(
            &state.cache_pool,
            &key,
            &format!("{first} {last}"),
            HELD_SECS,
        ),
        None => crate::cache::meta_cache_delete(&state.cache_pool, &key),
    };
    if let Err(error) = kept {
        tracing::debug!(?error, "download: what the file holds was not kept");
    }
}
