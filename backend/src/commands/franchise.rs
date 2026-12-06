//! The franchise around an anime: the IO loop that feeds the pure walk
//! (`commands::franchise_walk`) the listings and details it asks for.
//!
//! Each listing is the detailed relations read
//! ([`crate::meta::kitsu::KitsuClient::franchise_read`]), cached with
//! the artwork its pages carried under `kitsu:franchise-rel:v2:<id>`
//! for a week, or a day when it relates an anime that has not finished
//! ([`listing_ttl`]). Its
//! presigned artwork is warmed as it is written and read, as in the
//! other Kitsu caches that hold artwork
//! ([`crate::commands::kitsu_warm`]). Two reads of one listing at the
//! same time share one request. The entry asked
//! about takes its fields from the cached detail read
//! ([`crate::commands::kitsu::kitsu_anime_detail`]), which the show page
//! reading the same detail at the same time shares; every other entry,
//! from the listing that relates it.
//!
//! The walk decides from the listings alone. The artwork read beside
//! them ([`ReadArt`]) is kept for the franchise page, which frames its
//! banner from it (`commands::franchise_art`).

use std::collections::BTreeMap;

use futures_util::stream::{self, StreamExt};

use crate::app::AppState;
use crate::cache::ttl::{ANIME_DETAIL_TTL, EPISODES_TTL};
use crate::cache::{meta_cache_get, meta_cache_put};
use crate::commands::franchise_walk::{plan, Franchise, Plan};
use crate::commands::kitsu_warm::warm_signed_image_urls;
use crate::error::Result;
use crate::meta::inflight::Inflight;
use crate::meta::kitsu::{Artwork, FranchiseEntry, FranchiseListing, FranchiseRead, KitsuAnimeRef};

/// Listings read at the same time in one round of the walk.
const READS_AT_ONCE: usize = 4;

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
async fn listing_read(state: &AppState, id: &str) -> Result<FranchiseRead> {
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

/// The artwork a walk's reads carried, by anime: what the show's own
/// detail holds of the entries whose detail the walk read, and what
/// the listings hold of every anime they relate.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct ReadArt {
    /// From an entry's own detail, AniList's banner included where the
    /// detail carries it.
    pub details: BTreeMap<String, Artwork>,
    /// From the listings that relate an entry.
    pub listed: BTreeMap<String, Artwork>,
}

/// What the franchise surfaces show of an entry, from its detail.
#[must_use]
pub fn entry_from_detail(d: &KitsuAnimeRef) -> FranchiseEntry {
    let poster = d.poster_image.as_ref();
    let cover = d.cover_image.as_ref();
    FranchiseEntry {
        id: d.id.clone(),
        title: d.canonical_title.clone(),
        subtype: d.subtype.clone(),
        start: d.start_date.clone(),
        episodes: d.episode_count,
        status: d.status.clone(),
        poster: poster.and_then(|p| {
            p.medium
                .clone()
                .or_else(|| p.small.clone())
                .or_else(|| p.original.clone())
        }),
        cover: cover.and_then(|c| c.large.clone().or_else(|| c.original.clone())),
    }
}

/// The franchise around `anchor`.
///
/// # Errors
/// [`crate::error::AniError::InvalidKitsuId`] for a value that is not
/// an id, and the errors of the reads the walk asks for.
pub async fn franchise(state: &AppState, anchor: &str) -> Result<Franchise> {
    Ok(franchise_with_art(state, anchor).await?.0)
}

/// [`franchise`], with the artwork its reads carried.
///
/// # Errors
/// As [`franchise`].
pub async fn franchise_with_art(state: &AppState, anchor: &str) -> Result<(Franchise, ReadArt)> {
    let anchor = crate::kitsu_id::require(anchor)?;
    let mut known = BTreeMap::new();
    let mut details = BTreeMap::new();
    let mut art = ReadArt::default();
    loop {
        let (listings, wanted) = match plan(anchor, &known, &details) {
            Plan::Done(f) => return Ok((*f, art)),
            Plan::Need { listings, details } => (listings, details),
        };
        let read: Vec<(String, Result<FranchiseRead>)> = stream::iter(listings)
            .map(|id| async move {
                let read = listing_read(state, &id).await;
                (id, read)
            })
            .buffer_unordered(READS_AT_ONCE)
            .collect()
            .await;
        for (id, read) in read {
            let read = read?;
            art.listed.extend(read.art);
            known.insert(id, read.listing);
        }
        for id in wanted {
            let detail = crate::commands::kitsu::kitsu_anime_detail(state, &id).await?;
            art.details.insert(id.clone(), Artwork::of_detail(&detail));
            details.insert(id, entry_from_detail(&detail));
        }
    }
}

#[cfg(test)]
#[path = "franchise_test.rs"]
mod tests;
