//! One entry's relation listing, as the franchise walk
//! (`commands::franchise`) reads it: the detailed relations read
//! ([`crate::meta::kitsu::KitsuClient::franchise_read`]), cached with
//! the artwork its pages carried under `kitsu:franchise-rel:v2:<id>`
//! for a week, or a day when it relates an anime that has not finished
//! ([`listing_ttl`]). Its presigned artwork is warmed as it is written
//! and read, as in the other Kitsu caches that hold artwork
//! ([`crate::commands::kitsu_warm`]). Two reads of one listing at the
//! same time share one request.
//!
//! Split from `franchise.rs` for the per-file complexity bar; its tests
//! are that file's (`franchise_test.rs`).

use crate::app::AppState;
use crate::cache::ttl::{ANIME_DETAIL_TTL, EPISODES_TTL};
use crate::cache::{meta_cache_get, meta_cache_put};
use crate::commands::kitsu_warm::warm_signed_image_urls;
use crate::error::Result;
use crate::meta::inflight::Inflight;
use crate::meta::kitsu::{FranchiseListing, FranchiseRead};

/// The cache key of `id`'s listing.
pub(crate) fn listing_key(id: &str) -> String {
    format!("{}{id}", crate::cache::families::KITSU_FRANCHISE_RELATIONS)
}

/// How long a listing is cached, in seconds: a week when every anime
/// it relates has finished, else a day, since an airing entry's count
/// and status move (as [`crate::commands::kitsu::anime_detail_ttl`]
/// does for one show).
#[must_use]
pub fn listing_ttl(listing: &FranchiseListing) -> u64 {
    let finished = listing
        .relations
        .iter()
        .filter(|r| r.kind == "anime")
        .all(|r| r.entry.as_ref().and_then(|e| e.status.as_deref()) == Some("finished"));
    if finished {
        ANIME_DETAIL_TTL.as_secs()
    } else {
        EPISODES_TTL.as_secs()
    }
}

/// `id`'s relation listing, from the cache or Kitsu.
///
/// # Errors
/// As the client's, on a miss.
pub async fn franchise_listing(state: &AppState, id: &str) -> Result<FranchiseListing> {
    Ok(listing_read(state, id).await?.listing)
}

/// `id`'s relation listing with the artwork read beside it, from the
/// cache or Kitsu.
pub(crate) async fn listing_read(state: &AppState, id: &str) -> Result<FranchiseRead> {
    let key = listing_key(id);
    if let Some(body) = meta_cache_get(&state.cache_pool, &key)? {
        if let Ok(read) = serde_json::from_str::<FranchiseRead>(&body) {
            warm_listing_art(state, &read.listing);
            return Ok(read);
        }
    }
    // Keyed by the state as well as the id: one app has one state, and
    // two states (two tests) never share an answer.
    let running = format!("{:p}:{id}", std::ptr::from_ref(state));
    LISTINGS_IN_FLIGHT
        .run(running, || async {
            let read = state.kitsu.franchise_read(id).await?;
            if let Ok(body) = serde_json::to_string(&read) {
                let _ = meta_cache_put(&state.cache_pool, &key, &body, listing_ttl(&read.listing));
            }
            warm_listing_art(state, &read.listing);
            Ok(read)
        })
        .await
}

/// Fetches the bytes of the artwork a listing's entries are drawn
/// with: a related entry's art can be a presigned link that expires
/// long before the listing does. The entries' one poster and one cover
/// only. The sizes kept beside them are for the one show a franchise
/// page is named for, and are fetched when that page asks
/// (`commands::franchise_art`), not for every show a listing relates.
fn warm_listing_art(state: &AppState, listing: &FranchiseListing) {
    if let Ok(body) = serde_json::to_string(listing) {
        warm_signed_image_urls(state, &body);
    }
}

/// The listing reads in flight: two at once for one entry share one.
static LISTINGS_IN_FLIGHT: std::sync::LazyLock<Inflight<Result<FranchiseRead>>> =
    std::sync::LazyLock::new(Default::default);
