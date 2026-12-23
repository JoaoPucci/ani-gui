//! The listing row of every AniList media recording a MAL id, which the
//! episode map reads for ownership. Split from [`super`] so each file
//! stays inside the CRAP gate's per-file bar.

use crate::app::AppState;
use crate::cache::ttl::{ANILIST_ID_MAP_MISS_TTL, ANILIST_ID_MAP_TTL};
use crate::cache::{meta_cache_get, meta_cache_put};
use crate::error::Result;

fn recording_key(mal_id: u32) -> String {
    format!(
        "{}{mal_id}",
        crate::cache::families::ANILIST_MEDIA_RECORDING_MAL
    )
}

/// The reads of an id's recording media in flight, by lane, gate class
/// and id.
static RECORDING_IN_FLIGHT: std::sync::LazyLock<crate::meta::inflight::Inflight<Result<Vec<u32>>>> =
    std::sync::LazyLock::new(Default::default);

/// Every AniList media that records MAL's `mal_id`, in AniList id
/// order; empty when none does. Kept under its own row, its ids joined
/// by commas (empty for none), for as long as the single translations.
///
/// A miss is asked through the grouping read's lane
/// ([`crate::meta::anilist_recording`]), so ids asked together share a
/// page, and an id asked again while its read is out shares that read.
///
/// # Errors
/// Same as [`crate::meta::anilist::media_ids_recording_mal`]. Nothing is
/// remembered from a failed request.
pub(crate) async fn media_ids_recording_mal(
    state: &AppState,
    mal_id: u32,
    anilist_base: Option<&str>,
) -> Result<Vec<u32>> {
    let key = recording_key(mal_id);
    if let Ok(Some(body)) = meta_cache_get(&state.cache_pool, &key) {
        let ids: Option<Vec<u32>> = body
            .split(',')
            .filter(|s| !s.is_empty())
            .map(|s| s.parse().ok())
            .collect();
        if let Some(ids) = ids {
            return Ok(ids);
        }
    }
    let lane = crate::commands::strip_warm::fill_lane(state, anilist_base);
    // Shared within a gate class only: a show page's read never takes a
    // card check's answer, which the gate may have turned away sooner.
    let class = crate::meta::anilist_gate::current_class();
    // Kept before the shared read ends, so a read of the same id
    // arriving as it ends finds the row rather than asking again.
    RECORDING_IN_FLIGHT
        .run(format!("{lane}\u{0}{class:?}\u{0}{mal_id}"), || async {
            let ids = crate::meta::anilist_recording::recording_coalesced(
                &state.meta_http,
                &lane,
                mal_id,
                anilist_base,
            )
            .await?;
            keep_recording_row(state, &key, &ids);
            Ok(ids)
        })
        .await
}

/// Keep `ids`, the AniList media recording a MAL id, under `key`.
fn keep_recording_row(state: &AppState, key: &str, ids: &[u32]) {
    let body: Vec<String> = ids.iter().map(u32::to_string).collect();
    let ttl = if ids.is_empty() {
        ANILIST_ID_MAP_MISS_TTL
    } else {
        ANILIST_ID_MAP_TTL
    };
    let _ = meta_cache_put(&state.cache_pool, key, &body.join(","), ttl.as_secs());
}

/// Keep, with the video sources on, which AniList media record the
/// MyAnimeList ids of `kitsu_ids`, the shows of cards about to be
/// checked one at a time: each card's check reads it for its show's
/// filing, and asked here together they cost a page per fifty shows
/// ([`keep_recordings`]). Values that are not Kitsu ids are left out,
/// and each show is asked once. With the switch off nothing reads it,
/// and nothing is asked.
pub(crate) async fn keep_checks_recordings(
    state: &AppState,
    kitsu_ids: &[&str],
    anilist_base: Option<&str>,
) {
    if !matches!(
        crate::offer::mode::of(state).await,
        crate::offer::Mode::Sources(_)
    ) {
        return;
    }
    let mut shows: Vec<&str> = Vec::new();
    for id in kitsu_ids
        .iter()
        .filter_map(|raw| crate::kitsu_id::require(raw).ok())
    {
        if !shows.contains(&id) {
            shows.push(id);
        }
    }
    keep_recordings(state, &shows, anilist_base).await;
}

/// [`keep_checks_recordings`] in a task of its own, for a caller that
/// goes on without it: the read takes AniList's spare turns, and may wait
/// up to a minute for one. A card's check that reads a show's answer
/// while it is out shares the lookup (the lanes are keyed by `state`).
pub(crate) fn hand_on_checks_recordings(
    state: &std::sync::Arc<AppState>,
    kitsu_ids: Vec<String>,
    anilist_base: Option<&str>,
) {
    let state = std::sync::Arc::clone(state);
    let anilist_base = anilist_base.map(str::to_owned);
    // A task of its own starts with no class, which counts as the
    // viewer's: everything it sends is background.
    tokio::spawn(crate::meta::anilist_gate::in_background(async move {
        let shows: Vec<&str> = kitsu_ids.iter().map(String::as_str).collect();
        keep_checks_recordings(&state, &shows, anilist_base.as_deref()).await;
    }));
}

/// Keep which AniList media record each of `kitsu_ids`' MyAnimeList
/// ids, as a background fill, asked together: each fifty shows'
/// mappings first, then their lookups in one gathered moment, so they go
/// as one page ([`crate::meta::anilist_batch::gathered`]). For the reads
/// a list's card checks will make one show at a time.
pub(crate) async fn keep_recordings(
    state: &AppState,
    kitsu_ids: &[&str],
    anilist_base: Option<&str>,
) {
    for chunk in kitsu_ids.chunks(crate::meta::anilist_pages::PAGE_CAP) {
        futures_util::future::join_all(
            chunk
                .iter()
                .map(|id| crate::commands::external_ids::external_ids_for(state, id)),
        )
        .await;
        crate::meta::anilist_batch::gathered(futures_util::future::join_all(
            chunk
                .iter()
                .map(|id| keep_recording(state, id, anilist_base)),
        ))
        .await;
    }
}

/// Keep which AniList media record `kitsu_id`'s MyAnimeList id, as a
/// card's check asks it ([`media_ids_recording_mal`]), as a background
/// fill of the grouping read's own class
/// ([`crate::meta::anilist_gate::Class::Spare`]). Nothing for a show
/// Kitsu maps to no MAL id, or whose mappings were not read.
async fn keep_recording(state: &AppState, kitsu_id: &str, anilist_base: Option<&str>) {
    let Ok(ids) = crate::commands::external_ids::external_ids_for(state, kitsu_id).await else {
        return;
    };
    let Some(mal) = ids.mal else {
        return;
    };
    let _ = crate::meta::anilist_gate::in_background(crate::meta::anilist_gate::as_spare(
        media_ids_recording_mal(state, mal, anilist_base),
    ))
    .await;
}

#[cfg(test)]
#[path = "anilist_ids_listing_test.rs"]
mod tests;

#[cfg(test)]
#[path = "anilist_ids_listing_batch_test.rs"]
mod batch_tests;
