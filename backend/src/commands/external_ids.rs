//! The one way a command reads a show's external ids — the MAL and
//! AniList ids Kitsu's mappings carry for a Kitsu anime.
//!
//! Tracker id-resolution, the airing schedule, the banner and
//! episode-thumbnail backfills and aniskip all start from the same
//! `/anime/:id?include=mappings` answer, and a detail page with two
//! trackers connected asks for it twice at once. The answer is kept
//! in `meta_cache` under `kitsu:external-ids:v3:k<kitsu_id>`: thirty
//! days when both ids are present, a day when one is missing (see
//! [`external_ids_ttl`]). The row also keeps whether Kitsu has a cover
//! for the show, which the same answer carries ([`kitsu_has_cover`]). A failed read is kept nowhere — it says
//! nothing about the mapping. Reads of one show in flight together
//! share one request: the second waits for the first and takes its row
//! ([`in_flight`]), so a cold open costs one Kitsu request however
//! many surfaces ask at once.

use std::collections::HashMap;
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;

use crate::app::AppState;
use crate::cache::ttl::{EXTERNAL_IDS_PARTIAL_TTL, EXTERNAL_IDS_TTL};
use crate::cache::{meta_cache_get, meta_cache_put, SqlitePool};
use crate::error::Result;
use crate::meta::kitsu::{ExternalIds, KitsuMappings};

/// One async mutex per Kitsu id being read right now, in each app
/// state. Process-wide, like the account write locks, because the
/// reads that race arrive as separate HTTP requests; a static rather
/// than a field on `AppState`, which every test fixture constructs by
/// hand. Keyed by the state as well as the id, as the detail reads in
/// flight are: reads through the app's one state share a read, while
/// two states (two tests, or a held-fill retry's clone of the state)
/// never do, so one test's stalled read holds up no other test's. A
/// retry's clone shares the cache, and a read of it that misses at the
/// same moment as the state's own costs one more request to Kitsu. One
/// entry per state and show read this run — negligible for a desktop
/// session.
type InFlight = Mutex<HashMap<String, Arc<tokio::sync::Mutex<()>>>>;

fn in_flight(state: &AppState, kitsu_id: &str) -> Arc<tokio::sync::Mutex<()>> {
    static IN_FLIGHT: OnceLock<InFlight> = OnceLock::new();
    let mut map = IN_FLIGHT
        .get_or_init(InFlight::default)
        .lock()
        .expect("external-ids in-flight map poisoned");
    let key = format!("{:p}\u{0}{kitsu_id}", std::ptr::from_ref(state));
    Arc::clone(map.entry(key).or_default())
}

/// Cache key for one show's external ids. Versioned with the shape of
/// [`ExternalIds`]: a field added there moves the version so old rows
/// are not read as the new shape.
///
/// v2: the mappings parser requires Kitsu's anime document. A v1 row
/// with no ids may have been kept from a reply that was not that
/// document at all, and reads the same as a show with no mappings.
///
/// v3: the row keeps whether Kitsu has a cover for the show. A v2 row
/// says nothing about it, and is asked again rather than read as a
/// show with none.
fn external_ids_key(kitsu_id: &str) -> String {
    format!("{}{kitsu_id}", crate::cache::families::KITSU_EXTERNAL_IDS)
}

/// How long an answer from Kitsu's mappings is trusted. What is
/// present does not move, so a complete mapping — both trackers' ids
/// — is kept for [`EXTERNAL_IDS_TTL`]. What is missing may appear:
/// Kitsu adds the MAL mapping for a fresh seasonal show within days,
/// so an answer missing either id is re-asked after
/// [`EXTERNAL_IDS_PARTIAL_TTL`].
#[must_use]
pub(crate) fn external_ids_ttl(ids: &ExternalIds) -> Duration {
    if ids.mal.is_some() && ids.anilist.is_some() {
        EXTERNAL_IDS_TTL
    } else {
        EXTERNAL_IDS_PARTIAL_TTL
    }
}

/// The live row under `key`, when there is one this build can read. A
/// cache read that fails, or a row that does not parse, is not an
/// answer about the mapping: the caller asks Kitsu and overwrites it.
fn cached(pool: &SqlitePool, key: &str) -> Option<ExternalIds> {
    row(pool, key).map(|row| row.ids)
}

/// The body of a show's row: its ids, and whether Kitsu has a cover.
#[derive(serde::Serialize, serde::Deserialize)]
struct Row {
    #[serde(flatten)]
    ids: ExternalIds,
    cover: bool,
}

fn row(pool: &SqlitePool, key: &str) -> Option<Row> {
    meta_cache_get(pool, key)
        .ok()
        .flatten()
        .and_then(|body| serde_json::from_str::<Row>(&body).ok())
}

/// Write what Kitsu answered. Best-effort: a failed write costs one
/// more Kitsu request.
fn remember(pool: &SqlitePool, key: &str, mappings: &KitsuMappings) {
    let row = Row {
        ids: mappings.ids,
        cover: mappings.has_cover,
    };
    if let Ok(body) = serde_json::to_string(&row) {
        let _ = meta_cache_put(pool, key, &body, external_ids_ttl(&row.ids).as_secs());
    }
}

/// The ids Kitsu maps `kitsu_id` to, from the show's live mappings
/// row; `None` when there is none to read. Asks nothing.
pub(crate) fn kept_external_ids(pool: &SqlitePool, kitsu_id: &str) -> Option<ExternalIds> {
    cached(pool, &external_ids_key(kitsu_id))
}

/// Whether Kitsu has a cover for `kitsu_id`, from the show's live
/// mappings row; `None` when there is none to read. Asks nothing.
pub(crate) fn kitsu_has_cover(pool: &SqlitePool, kitsu_id: &str) -> Option<bool> {
    row(pool, &external_ids_key(kitsu_id)).map(|row| row.cover)
}

/// The MAL and AniList ids Kitsu maps `kitsu_id` to, from the cache
/// when a row is live and from Kitsu otherwise — once, however many
/// readers miss at the same moment.
///
/// # Errors
/// Whatever [`crate::meta::kitsu::KitsuClient::mappings_for_kitsu_id`]
/// answers with: Network / Upstream / ParseFailed.
pub(crate) async fn external_ids_for(state: &AppState, kitsu_id: &str) -> Result<ExternalIds> {
    let key = external_ids_key(kitsu_id);
    if let Some(ids) = cached(&state.cache_pool, &key) {
        return Ok(ids);
    }
    let lock = in_flight(state, kitsu_id);
    let _reading = lock.lock().await;
    // A read that finished while this one waited wrote the row.
    if let Some(ids) = cached(&state.cache_pool, &key) {
        return Ok(ids);
    }
    let mappings = state.kitsu.mappings_for_kitsu_id(kitsu_id).await?;
    remember(&state.cache_pool, &key, &mappings);
    Ok(mappings.ids)
}

#[cfg(test)]
#[path = "external_ids_test.rs"]
mod tests;

#[cfg(test)]
#[path = "external_ids_prop_test.rs"]
mod prop_tests;
