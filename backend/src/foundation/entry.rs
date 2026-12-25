//! Kitsu's entry for a show, read so that a show nobody opened is
//! asked for once.
//!
//! The entry is the row the show's page keeps
//! ([`crate::commands::kitsu::kitsu_anime_entry`] serves it, and
//! keeps Kitsu's answer as that row where the page would). For a
//! show Kitsu has no cover for it cannot: the page's row waits for
//! the banner the page asks AniList for, and one kept without it
//! would show the page a show with no banner until it expired. Such
//! an entry was served and dropped, and the next read asked Kitsu
//! again.
//!
//! So an entry the page's row does not hold is kept here, in a row
//! of the catalogue's own that no page reads. The page's row comes
//! first whenever it exists: it is the reading the rest of the app
//! shares, and it is refreshed by the page.

use std::sync::Arc;
use std::time::Duration;

use crate::app::AppState;
use crate::cache::{families, meta_cache_get, meta_cache_put};
use crate::meta::kitsu::KitsuAnimeRef;
use crate::offer::SourcesOn;

/// How long the catalogue's own copy of an entry is read: a day, as
/// the page keeps the entry of a show that may still change.
const KEPT_FOR: Duration = Duration::from_secs(24 * 60 * 60);

/// The key of the catalogue's own copy of `kitsu_id`'s entry, which
/// Kitsu's gone answer takes with the page's row
/// ([`crate::commands::kitsu_gone`]).
pub(crate) fn key(kitsu_id: &str) -> String {
    format!("{}{kitsu_id}", families::FOUNDATION_ENTRY)
}

fn page_row_exists(state: &AppState, kitsu_id: &str) -> bool {
    let page = crate::commands::kitsu::anime_detail_key(kitsu_id);
    matches!(meta_cache_get(&state.cache_pool, &page), Ok(Some(_)))
}

/// What a kept entry of Kitsu's says of a show, as far as it says it.
#[derive(Debug, Default, serde::Deserialize)]
#[serde(default)]
pub(super) struct Kept {
    /// Kitsu's count of its episodes.
    pub(super) episode_count: Option<u32>,
    /// When it began airing.
    pub(super) start_date: Option<String>,
    /// Kitsu's status: `finished`, `current`, ...
    pub(super) status: Option<String>,
    /// Kitsu's kind: `TV`, `movie`, ...
    pub(super) subtype: Option<String>,
}

/// The catalogue's own copy of `kitsu_id`'s entry, unless Kitsu last
/// answered the show gone. Kitsu's gone answer takes the copy
/// ([`crate::commands::kitsu_gone`]), but a read Kitsu served before
/// it keeps its copy once it has the entry, outside the verdict's
/// step, and can land it after: the mark then still stands beside it.
/// A mark that cannot be read reads no copy.
fn copy(state: &AppState, kitsu_id: &str) -> Option<String> {
    if crate::commands::kitsu_gone::is_gone(state, kitsu_id).unwrap_or(true) {
        return None;
    }
    meta_cache_get(&state.cache_pool, &key(kitsu_id))
        .ok()
        .flatten()
}

/// Kitsu's entry for `kitsu_id` as the app has kept it, asking nobody:
/// the page's row when there is one, else the catalogue's own copy
/// while Kitsu has not answered the show gone. Each fact is read on
/// its own, so a row without one still gives the others, and a fact
/// the page's row lacks is not looked for in the copy. The notes'
/// hold, handed no status, reads it from the page's row alone
/// ([`crate::sources::notes::holds_kept`]).
pub(super) fn kept(state: &AppState, kitsu_id: &str) -> Option<Kept> {
    let page = crate::commands::kitsu::anime_detail_key(kitsu_id);
    let parsed = |body: String| serde_json::from_str(&body).ok();
    meta_cache_get(&state.cache_pool, &page)
        .ok()
        .flatten()
        .and_then(parsed)
        .or_else(|| copy(state, kitsu_id).and_then(parsed))
}

/// Kitsu's entry for `kitsu_id`: the page's row when there is one,
/// else the catalogue's own copy while Kitsu has not answered the show
/// gone, else Kitsu's answer, which is then kept as that copy unless
/// the read kept it as the page's row.
/// `None` when Kitsu did not answer and nothing is kept.
pub(super) async fn entry(
    state: &Arc<AppState>,
    _on: SourcesOn,
    kitsu_id: &str,
    anilist: Option<&str>,
) -> Option<KitsuAnimeRef> {
    if !page_row_exists(state, kitsu_id) {
        if let Some(kept) = copy(state, kitsu_id).and_then(|body| serde_json::from_str(&body).ok())
        {
            return Some(kept);
        }
    }
    let read = crate::commands::kitsu::kitsu_anime_entry(state, kitsu_id, anilist)
        .await
        .inspect_err(|error| {
            tracing::debug!(kitsu_id, ?error, "foundation: Kitsu's entry was not read");
        })
        .ok()?;
    if !page_row_exists(state, kitsu_id) {
        if let Ok(body) = serde_json::to_string(&read) {
            let _ = meta_cache_put(&state.cache_pool, &key(kitsu_id), &body, KEPT_FOR.as_secs());
        }
    }
    Some(read)
}
