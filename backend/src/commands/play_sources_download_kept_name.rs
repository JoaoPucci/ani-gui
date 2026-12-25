//! The name a download found a show filed under in a chosen folder,
//! kept so the show's later episodes there go to the same folder.
//! Split from [`super`] for the per-file complexity bar.

use std::path::Path;

use crate::app::AppState;

/// How long the name a download found is kept: a year, renewed by
/// each download that finds it.
const KEPT_NAME_SECS: u64 = 365 * 24 * 60 * 60;

/// The key the name kept for show `kitsu` in `chosen` lives under: the
/// folder as the filesystem resolves it, so one folder written two
/// ways (a trailing separator, a `.`, a link, another case on Windows)
/// is one key. As written, tidied, when it cannot be resolved.
pub(in crate::commands) fn kept_name_key(kitsu: &str, chosen: &Path) -> String {
    let folder = std::fs::canonicalize(chosen)
        .unwrap_or_else(|_| chosen.components().collect::<std::path::PathBuf>());
    format!(
        "{}{kitsu}:{}",
        crate::cache::families::DOWNLOAD_FILED,
        folder.display()
    )
}

/// The name an earlier download found the show `kitsu` filed under in
/// `chosen`.
pub(super) fn kept_name(state: &AppState, kitsu: &str, chosen: &Path) -> Option<String> {
    crate::cache::meta_cache_get(&state.cache_pool, &kept_name_key(kitsu, chosen))
        .ok()
        .flatten()
}

/// Keep `name` as the one the show `kitsu` is filed under in
/// `chosen`, unless it is the catalogue's `title`, which every
/// download files under anyway.
pub(super) fn keep_name(state: &AppState, kitsu: &str, chosen: &Path, name: &str, title: &str) {
    if kitsu.is_empty() || name == title {
        return;
    }
    let key = kept_name_key(kitsu, chosen);
    if let Err(error) = crate::cache::meta_cache_put(&state.cache_pool, &key, name, KEPT_NAME_SECS)
    {
        tracing::debug!(?error, "download: the folder's name was not kept");
    }
}
