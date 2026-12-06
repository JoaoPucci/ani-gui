//! The franchise around an anime: the IO loop that feeds the pure walk
//! (`commands::franchise_walk`) the listings and details it asks for.
//!
//! Each listing is read and cached by `commands::franchise_listing`,
//! whose functions are exported from here. The entry asked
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
// The tests that seed a listing name its key from here.
#[cfg(test)]
pub(crate) use crate::commands::franchise_listing::listing_key;
use crate::commands::franchise_listing::listing_read;
pub use crate::commands::franchise_listing::{franchise_listing, listing_ttl};
use crate::commands::franchise_walk::{plan, Franchise, Plan};
use crate::error::Result;
use crate::meta::kitsu::{Artwork, FranchiseEntry, FranchiseRead, KitsuAnimeRef};

/// Listings read at the same time in one round of the walk.
const READS_AT_ONCE: usize = 4;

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
