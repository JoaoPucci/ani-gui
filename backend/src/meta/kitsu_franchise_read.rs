//! The relations read the franchise walk works from: every entry Kitsu
//! relates an anime to, with what a watch-order strip shows of each
//! related anime (title, format, start, count, status, artwork), paged
//! past Kitsu's twenty per page, in id order so the offsets hold.
//!
//! Separate from [`super::relations`] (`media_relationships`), which
//! asks one page with no titles or artwork and feeds the tracker map;
//! the two are cached under families of their own.
//!
//! Beside the listing the read keeps each related anime's artwork in
//! every size Kitsu serves ([`Artwork`]): an entry carries one poster
//! and one cover, which is all a card draws, and the franchise page
//! frames its banner from the sizes the show's own page picks from.

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

use super::{KitsuAnimeRef, KitsuClient, KitsuCoverImage, KitsuPosterImage};
use crate::error::{AniError, Result};

#[path = "kitsu_franchise_parse.rs"]
mod parse;
pub use parse::parse_franchise_page;

/// What the franchise surfaces show of one anime.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct FranchiseEntry {
    /// Its Kitsu id.
    pub id: String,
    /// Kitsu's canonical title.
    pub title: String,
    /// Its subtype as Kitsu serves it: `TV`, `movie`, `OVA`, ….
    pub subtype: Option<String>,
    /// The day it started, `YYYY-MM-DD`.
    pub start: Option<String>,
    /// Its episode count.
    pub episodes: Option<u32>,
    /// Its status: `finished`, `current`, ….
    pub status: Option<String>,
    /// Its poster: the medium size, else small, else the original.
    pub poster: Option<String>,
    /// Its cover: the large size, else the original.
    pub cover: Option<String>,
}

/// An anime's artwork as a hero banner is picked from it: Kitsu's cover
/// and poster in every size it serves, and AniList's banner where the
/// app holds one. The fields are the ones a show's detail carries
/// ([`KitsuAnimeRef`]), under the same names.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Artwork {
    /// AniList's banner for the show, when the app holds it; absent
    /// when it does not.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub anilist_banner: Option<String>,
    /// Kitsu's cover, or none where Kitsu has none.
    pub cover_image: Option<KitsuCoverImage>,
    /// Kitsu's poster, or none where Kitsu has none.
    pub poster_image: Option<KitsuPosterImage>,
}

impl Artwork {
    /// The artwork a show's detail carries.
    #[must_use]
    pub fn of_detail(d: &KitsuAnimeRef) -> Self {
        Self {
            anilist_banner: d.anilist_banner.clone(),
            cover_image: d.cover_image.clone(),
            poster_image: d.poster_image.clone(),
        }
    }

    /// The artwork an entry alone carries: its one cover and its one
    /// poster, each in the slot the entry prefers.
    #[must_use]
    pub fn of_entry(e: &FranchiseEntry) -> Self {
        Self {
            anilist_banner: None,
            cover_image: e.cover.clone().map(|large| KitsuCoverImage {
                tiny: None,
                small: None,
                large: Some(large),
                original: None,
            }),
            poster_image: e.poster.clone().map(|medium| KitsuPosterImage {
                tiny: None,
                small: None,
                medium: Some(medium),
                large: None,
                original: None,
            }),
        }
    }
}

/// One relation of an entry's listing.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct FranchiseRelation {
    /// How Kitsu relates it: `sequel`, `side_story`, `summary`, ….
    pub role: String,
    /// The related resource's type: `anime` or `manga`.
    pub kind: String,
    /// Its Kitsu id.
    pub id: String,
    /// Its subtype.
    pub subtype: Option<String>,
    /// What the surfaces show of it, for an anime.
    pub entry: Option<FranchiseEntry>,
}

/// Every relation Kitsu lists for an entry, as far as the pages read
/// reached.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct FranchiseListing {
    /// The relations, in Kitsu's order across the pages read.
    pub relations: Vec<FranchiseRelation>,
    /// Whether they are every relation Kitsu counts: false when the
    /// page cap cut the listing short.
    pub complete: bool,
}

/// A listing as it was read, with the artwork its pages carried.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct FranchiseRead {
    /// The listing.
    #[serde(flatten)]
    pub listing: FranchiseListing,
    /// Each related anime's artwork, by its Kitsu id. A stored body
    /// without the field reads as a listing that carried none, and a
    /// banner is then picked from each entry's one cover and one
    /// poster; every body this read stores has it.
    #[serde(default)]
    pub art: BTreeMap<String, Artwork>,
}

/// One page of a listing: its relations, how many rows it held (a
/// relation pointing nowhere included) and how many Kitsu counts in
/// all.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FranchisePage {
    /// The relations that point somewhere.
    pub relations: Vec<FranchiseRelation>,
    /// Each related anime's artwork, by its Kitsu id.
    pub art: BTreeMap<String, Artwork>,
    /// The rows the page held.
    pub read: usize,
    /// Kitsu's `meta.count`.
    pub count: Option<usize>,
}

/// Relations asked per page — the most Kitsu serves at once.
pub const FRANCHISE_PAGE_LIMIT: usize = 20;
/// Pages read at most per listing. A listing longer than this is read
/// as incomplete.
pub const FRANCHISE_MAX_PAGES: usize = 5;
/// The fields asked of each related anime.
pub const FRANCHISE_ANIME_FIELDS: &str =
    "canonicalTitle,subtype,status,episodeCount,startDate,posterImage,coverImage";

/// Whether another page is worth asking for, after `pages` pages that
/// held `rows` rows in all, the last of them `last_read`, with Kitsu
/// counting `count`.
#[must_use]
pub fn more_pages(pages: usize, rows: usize, last_read: usize, count: Option<usize>) -> bool {
    pages < FRANCHISE_MAX_PAGES && last_read > 0 && count.is_some_and(|c| rows < c)
}

/// Whether `rows` rows read are every relation Kitsu counts.
#[must_use]
pub fn listing_complete(rows: usize, count: Option<usize>) -> bool {
    count.is_some_and(|c| rows >= c)
}

impl KitsuClient {
    /// Every relation Kitsu lists for `anime_id`, with each related
    /// anime's title, format, start, count, status and artwork, paged
    /// while Kitsu counts more, up to [`FRANCHISE_MAX_PAGES`].
    ///
    /// # Errors
    /// [`AniError::Network`] when Kitsu cannot be reached,
    /// [`AniError::Upstream`] for a non-success status, and the
    /// parser's errors.
    pub async fn franchise_relations(&self, anime_id: &str) -> Result<FranchiseListing> {
        Ok(self.franchise_read(anime_id).await?.listing)
    }

    /// [`Self::franchise_relations`], with the artwork the pages carried
    /// of each related anime.
    ///
    /// # Errors
    /// As [`Self::franchise_relations`].
    pub async fn franchise_read(&self, anime_id: &str) -> Result<FranchiseRead> {
        let mut relations = Vec::new();
        let mut art = BTreeMap::new();
        let mut rows = 0;
        let mut pages = 0;
        loop {
            let page = self.franchise_page(anime_id, rows).await?;
            pages += 1;
            rows += page.read;
            relations.extend(page.relations);
            art.extend(page.art);
            if !more_pages(pages, rows, page.read, page.count) {
                return Ok(FranchiseRead {
                    listing: FranchiseListing {
                        relations,
                        complete: listing_complete(rows, page.count),
                    },
                    art,
                });
            }
        }
    }

    async fn franchise_page(&self, anime_id: &str, offset: usize) -> Result<FranchisePage> {
        let resp = self
            .http
            .get(format!(
                "{}/anime/{}/media-relationships",
                self.base, anime_id
            ))
            .header(reqwest::header::ACCEPT, "application/vnd.api+json")
            .query(&[
                ("include", "destination".to_string()),
                ("fields[anime]", FRANCHISE_ANIME_FIELDS.to_string()),
                ("fields[manga]", "subtype".to_string()),
                ("page[limit]", FRANCHISE_PAGE_LIMIT.to_string()),
                ("page[offset]", offset.to_string()),
                ("sort", "id".to_string()),
            ])
            .send()
            .await
            .map_err(|_| AniError::Network)?;
        if !resp.status().is_success() {
            return Err(AniError::Upstream {
                status: resp.status().as_u16(),
            });
        }
        let body = resp.bytes().await.map_err(|_| AniError::Network)?;
        parse_franchise_page(&body)
    }
}

#[cfg(test)]
#[path = "kitsu_franchise_read_test.rs"]
mod tests;

#[cfg(test)]
#[path = "kitsu_franchise_read_prop_test.rs"]
mod prop_tests;
