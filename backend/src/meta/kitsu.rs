//! Kitsu JSON:API client and parser.
//!
//! Two layers: pure functions [`parse_search_response`] / [`parse_anime_response`]
//! that decode bytes into [`KitsuAnimeRef`] (fixture-driven unit tests), and an
//! async [`KitsuClient`] that wraps the shared `reqwest::Client` (wiremock
//! integration tests).
//!
//! Kitsu returns:
//! - `posterImage` — 5:7 portrait, keys `tiny / small / medium / large / original`
//! - `coverImage`  — 21:5 banner, keys `tiny / small / large / original` (no `medium`)
//! - both can be `null` on the wire; ~50% of currently-airing top results have
//!   `coverImage: null` per ad-hoc inspection. UI handles fallback.
//!
//! `averageRating` arrives as a string (e.g. `"83.98"`) and is parsed to
//! `f32` here so callers can compute / compare without re-parsing.

use std::collections::HashMap;

use serde::{Deserialize, Serialize};

use crate::error::{AniError, Result};

use super::kitsu_page::{next_offset, search_text, KitsuSearchPage, SearchOrder};

/// Kitsu API base URL. Override in tests via [`KitsuClient::with_base`].
pub const KITSU_BASE: &str = "https://kitsu.io/api/edge";

/// Sparse fieldset we ask Kitsu to return. Listed verbatim so the fixture
/// HTTP requests in tests can match the same string.
pub const ANIME_FIELDS: &str = "canonicalTitle,titles,abbreviatedTitles,slug,synopsis,startDate,endDate,episodeCount,averageRating,subtype,status,posterImage,coverImage,ageRating,popularityRank";

/// Sparse fieldset for the episode resource. Same convention as
/// [`ANIME_FIELDS`] — kept verbatim so wiremock can match exactly.
pub const EPISODE_FIELDS: &str =
    "canonicalTitle,seasonNumber,number,relativeNumber,length,synopsis,airdate,thumbnail";

/// Public, framework-free Kitsu anime view. Mirrors the attributes our UI
/// consumes — search hits and detail responses share this shape because
/// our `fields[anime]` request asks for the same set in both.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct KitsuAnimeRef {
    /// Stringified Kitsu anime id (e.g. `"12"` for One Piece).
    pub id: String,
    /// Title Kitsu considers canonical (often the romanized Japanese form,
    /// but for some shows — Stone Ocean, Stardust Crusaders — the English
    /// rendering wins). Don't assume romanization.
    pub canonical_title: String,
    /// Localized title variants Kitsu serves under `attributes.titles`.
    /// Common keys: `en`, `en_jp` (romanized JP), `en_us`, `ja_jp` (kana).
    /// Used by the play flow to retry provider lookups under the romanized
    /// form when the canonical (often English) name doesn't match its
    /// index — see `commands/play.rs`. Always present, possibly empty;
    /// absent in a ref the renderer sends back from an older cache.
    #[serde(default)]
    pub titles: HashMap<String, String>,
    /// Romanized mashup aliases Kitsu serves under
    /// `attributes.abbreviatedTitles` (e.g. `"Yuu Gi Ou: Duel Monsters
    /// 5DS"`). Separate from the localized `titles` map and often the
    /// ONLY string the provider's fuzzy index resolves to the right show
    /// when the canonical/localized names surface a wrong sibling — so
    /// the play/availability resolver appends them as last-resort
    /// fallback queries (see `altTitlesFromKitsu`). Always present,
    /// possibly empty; absent in a ref the renderer sends back from an
    /// older cache.
    #[serde(default)]
    pub abbreviated_titles: Vec<String>,
    /// URL slug Kitsu uses on its public site (`kitsu.io/anime/<slug>`).
    pub slug: Option<String>,
    /// Long-form synopsis. Often several paragraphs.
    pub synopsis: Option<String>,
    /// Start of broadcast as `YYYY-MM-DD` (Kitsu's wire format).
    pub start_date: Option<String>,
    /// End of broadcast as `YYYY-MM-DD`. Null while currently airing.
    pub end_date: Option<String>,
    /// Total episode count when known. Null for ongoing series.
    pub episode_count: Option<u32>,
    /// Aggregate rating on Kitsu's 0–100 scale (Kitsu serializes as
    /// string; we parse to `f32`). Null when too few ratings exist.
    pub average_rating: Option<f32>,
    /// `TV`, `movie`, `OVA`, `special`, etc.
    pub subtype: Option<String>,
    /// `current`, `finished`, `tba`, `unreleased`, etc.
    pub status: Option<String>,
    /// Content rating (`G`, `PG`, `R`, etc.) when assigned.
    pub age_rating: Option<String>,
    /// Kitsu's popularity rank (1 = most popular).
    pub popularity_rank: Option<u32>,
    /// Portrait poster URLs (5:7). Always present in our experience.
    pub poster_image: Option<KitsuPosterImage>,
    /// Banner cover URLs (21:5). Often null — UI must fall back.
    pub cover_image: Option<KitsuCoverImage>,
    /// AniList's `bannerImage` for the same show, when an AniList
    /// request the app already made carried one. Never fetched for
    /// its own sake; absent from the wire and from cache rows when
    /// unknown.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub anilist_banner: Option<String>,
}

/// 5:7 portrait poster URLs at the Kitsu-rendered sizes.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct KitsuPosterImage {
    /// 110×156 thumbnail.
    pub tiny: Option<String>,
    /// 284×402 small.
    pub small: Option<String>,
    /// 390×554 medium.
    pub medium: Option<String>,
    /// 550×780 large — what most card layouts use.
    pub large: Option<String>,
    /// Source-resolution upload, no resampling.
    pub original: Option<String>,
}

/// 21:5 banner cover URLs at the Kitsu-rendered sizes. Note the absence
/// of `medium` — Kitsu doesn't expose that variant for covers.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct KitsuCoverImage {
    /// 1840×440 tiny.
    pub tiny: Option<String>,
    /// 2208×528 small.
    pub small: Option<String>,
    /// 3360×800 large — what hero banners use.
    pub large: Option<String>,
    /// Source-resolution upload, no resampling.
    pub original: Option<String>,
}

impl KitsuCoverImage {
    /// AniList's banner standing in for a cover Kitsu does not have:
    /// the one upload, in the two slots a hero banner is drawn from.
    #[must_use]
    pub fn of_banner(banner: String) -> Self {
        Self {
            tiny: None,
            small: None,
            large: Some(banner.clone()),
            original: Some(banner),
        }
    }
}

/// One episode in a Kitsu anime's episode list. Kitsu only renders the
/// `original` size for thumbnails — no tiny/small variants like for the
/// poster + cover. The frontend can downscale via the image-cache layer.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct KitsuEpisode {
    /// Stringified Kitsu episode id (e.g. `"103482"` for One Piece ep 1).
    pub id: String,
    /// Title Kitsu considers canonical for this episode.
    pub canonical_title: Option<String>,
    /// Season this episode belongs to. `1` for shows that don't break
    /// into multiple seasons in Kitsu's data model.
    pub season_number: Option<u32>,
    /// Overall episode number across the show (`1`-based).
    pub number: Option<u32>,
    /// Episode number within the season (`1`-based).
    pub relative_number: Option<u32>,
    /// Length in minutes. Null for unaired or unknown.
    pub length: Option<u32>,
    /// Long-form description of the episode. Spoiler-heavy — UIs may
    /// want to gate behind a "show synopsis" toggle.
    pub synopsis: Option<String>,
    /// Airdate as `YYYY-MM-DD`.
    pub airdate: Option<String>,
    /// Thumbnail still — only `original` is exposed by Kitsu.
    pub thumbnail: Option<KitsuEpisodeThumbnail>,
}

/// Single-size thumbnail Kitsu exposes for episodes. Unlike posters
/// + covers, no tiny/small/large variants — just the original upload.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct KitsuEpisodeThumbnail {
    /// Source-resolution upload (Kitsu doesn't resample).
    pub original: Option<String>,
}

// --- Wire types (private to this module) ---------------------------------

#[derive(Deserialize)]
struct ApiList<T> {
    data: Vec<T>,
}

#[derive(Deserialize)]
struct ApiSingle<T> {
    data: T,
}

#[derive(Deserialize)]
struct AnimeResource {
    id: String,
    attributes: AnimeAttributes,
}

#[derive(Deserialize)]
struct EpisodeResource {
    id: String,
    attributes: EpisodeAttributes,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct EpisodeAttributes {
    canonical_title: Option<String>,
    season_number: Option<u32>,
    number: Option<u32>,
    relative_number: Option<u32>,
    length: Option<u32>,
    synopsis: Option<String>,
    airdate: Option<String>,
    thumbnail: Option<KitsuEpisodeThumbnail>,
}

fn into_episode(r: EpisodeResource) -> KitsuEpisode {
    KitsuEpisode {
        id: r.id,
        canonical_title: r.attributes.canonical_title,
        season_number: r.attributes.season_number,
        number: r.attributes.number,
        relative_number: r.attributes.relative_number,
        length: r.attributes.length,
        synopsis: r.attributes.synopsis,
        airdate: r.attributes.airdate,
        thumbnail: r.attributes.thumbnail,
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct AnimeAttributes {
    canonical_title: Option<String>,
    /// Kitsu's localized titles map. Wire shape: `{ en, en_jp, ja_jp[, en_us] }`.
    /// Some entries omit individual keys, so deserialize defensively as an
    /// open map. Null on the wire is rare but handled — defaults to empty.
    #[serde(default)]
    titles: HashMap<String, Option<String>>,
    /// `abbreviatedTitles` is an array of strings; some entries omit the
    /// key and a few send `null`. `Option<Vec<_>>` + default tolerates
    /// all three (missing → None, null → None, array → Some).
    #[serde(default)]
    abbreviated_titles: Option<Vec<String>>,
    slug: Option<String>,
    synopsis: Option<String>,
    start_date: Option<String>,
    end_date: Option<String>,
    episode_count: Option<u32>,
    #[serde(default, deserialize_with = "deserialize_optional_f32_string")]
    average_rating: Option<f32>,
    subtype: Option<String>,
    status: Option<String>,
    age_rating: Option<String>,
    popularity_rank: Option<u32>,
    poster_image: Option<KitsuPosterImage>,
    cover_image: Option<KitsuCoverImage>,
}

fn deserialize_optional_f32_string<'de, D>(
    deserializer: D,
) -> std::result::Result<Option<f32>, D::Error>
where
    D: serde::Deserializer<'de>,
{
    let opt: Option<String> = Option::deserialize(deserializer)?;
    match opt {
        None => Ok(None),
        Some(s) if s.is_empty() => Ok(None),
        Some(s) => s.parse::<f32>().map(Some).map_err(serde::de::Error::custom),
    }
}

/// Whether a Kitsu entry is a music video (`subtype == "music"`: a
/// YOASOBI MV, an OP/ED single, etc.). Every list surface drops these.
/// The provider does carry some: hianime listed 81 music videos on
/// 2026-11-16, of which about 20 played and the rest answered "not
/// found". Kitsu lists far more than that, so offering them would fill
/// search with cards the availability filter then takes away as not
/// carried. The ratio is what keeps them out, and the filter is to be
/// revisited with the deferred-work entry on search results the
/// provider turns out not to carry. Detail-by-id
/// (`parse_anime_response`) is intentionally NOT filtered; a
/// directly-opened music entry still loads and is shown as unavailable.
fn is_music_subtype(subtype: Option<&str>) -> bool {
    subtype.is_some_and(|s| s.eq_ignore_ascii_case("music"))
}

/// Strip `subtype == "music"` entries from a list of refs. Applied both at
/// parse time AND at the cache-serving layer — search, trending, and
/// top-rated deserialize a cached `Vec<KitsuAnimeRef>` without re-parsing,
/// so a list cached before this filter existed would still serve music
/// unless sanitized on read. Self-healing: no cache version bump or manual
/// eviction needed.
pub fn drop_music(refs: Vec<KitsuAnimeRef>) -> Vec<KitsuAnimeRef> {
    refs.into_iter()
        .filter(|r| !is_music_subtype(r.subtype.as_deref()))
        .collect()
}

fn into_ref(r: AnimeResource) -> KitsuAnimeRef {
    KitsuAnimeRef {
        id: r.id,
        canonical_title: r.attributes.canonical_title.unwrap_or_default(),
        // Drop null values so consumers don't have to guard each key.
        titles: r
            .attributes
            .titles
            .into_iter()
            .filter_map(|(k, v)| v.map(|s| (k, s)))
            .collect(),
        // Drop empty / whitespace-only aliases so the resolver never
        // fires a junk provider query.
        abbreviated_titles: r
            .attributes
            .abbreviated_titles
            .unwrap_or_default()
            .into_iter()
            .filter(|s| !s.trim().is_empty())
            .collect(),
        slug: r.attributes.slug,
        synopsis: r.attributes.synopsis,
        start_date: r.attributes.start_date,
        end_date: r.attributes.end_date,
        episode_count: r.attributes.episode_count,
        average_rating: r.attributes.average_rating,
        subtype: r.attributes.subtype,
        status: r.attributes.status,
        age_rating: r.attributes.age_rating,
        popularity_rank: r.attributes.popularity_rank,
        poster_image: r.attributes.poster_image,
        anilist_banner: None,
        cover_image: r.attributes.cover_image,
    }
}

// --- Pure parsers --------------------------------------------------------

/// Parse one page of a search, keeping where the next page starts.
/// `offset` and `limit` are the ones the page was requested with.
///
/// # Errors
/// Returns [`AniError::ParseFailed`] if the body isn't valid JSON:API for
/// an anime collection.
pub fn parse_search_page(body: &[u8], offset: u32, limit: u8) -> Result<KitsuSearchPage> {
    #[derive(Deserialize)]
    struct Links {
        next: Option<String>,
    }
    #[derive(Deserialize)]
    struct Meta {
        count: Option<u64>,
    }
    #[derive(Deserialize)]
    struct Page {
        data: Vec<AnimeResource>,
        links: Option<Links>,
        meta: Option<Meta>,
    }
    let parsed: Page = serde_json::from_slice(body).map_err(|e| AniError::ParseFailed {
        detail: format!("kitsu search parse: {e}"),
    })?;
    let has_next_link = parsed.links.and_then(|l| l.next).is_some();
    let count = parsed.meta.and_then(|m| m.count);
    let next = next_offset(offset, limit, parsed.data.len(), has_next_link, count);
    Ok(KitsuSearchPage {
        hits: drop_music(parsed.data.into_iter().map(into_ref).collect()),
        next_offset: next,
    })
}

/// Parse `{ "data": [...] }` into a list of refs. Used for search.
///
/// # Errors
/// Returns [`AniError::ParseFailed`] if the body isn't valid JSON:API for
/// an anime collection.
pub fn parse_search_response(body: &[u8]) -> Result<Vec<KitsuAnimeRef>> {
    let parsed: ApiList<AnimeResource> =
        serde_json::from_slice(body).map_err(|e| AniError::ParseFailed {
            detail: format!("kitsu search parse: {e}"),
        })?;
    Ok(drop_music(parsed.data.into_iter().map(into_ref).collect()))
}

/// Parse `{ "data": {...} }` into a single ref. Used for `/anime/:id`.
///
/// # Errors
/// Returns [`AniError::ParseFailed`] if the body isn't valid JSON:API for
/// a single anime resource.
pub fn parse_anime_response(body: &[u8]) -> Result<KitsuAnimeRef> {
    let parsed: ApiSingle<AnimeResource> =
        serde_json::from_slice(body).map_err(|e| AniError::ParseFailed {
            detail: format!("kitsu detail parse: {e}"),
        })?;
    Ok(into_ref(parsed.data))
}

/// Parse the response of a `/mappings?include=item` lookup into the
/// referenced anime. Returns `None` when the lookup found no mapping
/// (empty `data`, or a mapping whose item is null) or the anime is a
/// music entry; fails when a mapping carries no item or names an anime
/// the reply does not include, since such a reply says nothing of the
/// show.
///
/// Used by [`KitsuClient::lookup_by_mal_id`] and
/// [`KitsuClient::lookup_by_anilist_id`] — the AniList trending feed and
/// the Watch Later rail feed tracker ids in and get full Kitsu refs out,
/// in a single round-trip per lookup.
///
/// # Errors
/// Returns [`AniError::ParseFailed`] when the body isn't valid
/// JSON:API, a mapping carries no item, or the mapped anime is not
/// included.
pub fn parse_mappings_response(body: &[u8]) -> Result<Option<KitsuAnimeRef>> {
    #[derive(Deserialize)]
    struct Wrap {
        data: Vec<Mapping>,
        #[serde(default)]
        included: Vec<AnimeResource>,
    }
    // The lookup asks for each mapping's item: a mapping without one
    // is no answer, where an item given as null maps to nothing.
    #[derive(Deserialize)]
    struct Mapping {
        relationships: MappingRelationships,
    }
    #[derive(Deserialize)]
    struct MappingRelationships {
        item: Item,
    }
    #[derive(Deserialize)]
    struct Item {
        data: crate::meta::present::Present<ItemRef>,
    }
    #[derive(Deserialize)]
    struct ItemRef {
        id: String,
    }

    let parsed: Wrap = serde_json::from_slice(body).map_err(|e| AniError::ParseFailed {
        detail: format!("kitsu mappings parse: {e}"),
    })?;
    let target_id = parsed
        .data
        .into_iter()
        .find_map(|m| m.relationships.item.data.into_inner().map(|r| r.id));
    let Some(target_id) = target_id else {
        return Ok(None);
    };
    // The lookup asks for the mapped anime to be included: a reply
    // that leaves it out says nothing of the show, and reading it as
    // no match would be kept as a dead end.
    let anime = parsed
        .included
        .into_iter()
        .find(|r| r.id == target_id)
        .ok_or_else(|| AniError::ParseFailed {
            detail: format!("kitsu mappings parse: anime {target_id} not included"),
        })?;
    // Every bridge from a tracker id to a Kitsu card resolves its id
    // here (`lookup_by_mal_id` and `lookup_by_anilist_id`, behind the
    // AniList trending feed and the Watch Later rail, whose cached ids
    // were written from this parse), so a music-subtype mapping
    // resolves to None and never reaches a list surface or the
    // availability warmer. It is not the only mappings reader: the episode
    // map's owner lookup (`anime_by_external_id`) parses with
    // `kitsu_mapped::parse_mapped_anime_response`, which drops music
    // entries on its own.
    Ok(Some(into_ref(anime)).filter(|r| !is_music_subtype(r.subtype.as_deref())))
}

/// Pull the `myanimelist/anime` external id out of a Kitsu anime
/// response that was fetched with `?include=mappings`. Walks the
/// `included` array (mappings live there as side-loaded resources
/// per JSON:API), finds the one whose `externalSite` is
/// `"myanimelist/anime"`, and parses its `externalId` as an
/// integer. Returns `None` when:
///   - The response has no `included` array, or
///   - No included resource is a MAL mapping, or
///   - The external id isn't a valid integer.
///
/// # Errors
/// Returns [`AniError::ParseFailed`] when the body isn't valid
/// JSON:API for an anime resource.
pub fn parse_mal_id_from_mappings(body: &[u8]) -> Result<Option<u32>> {
    Ok(parse_external_ids_from_mappings(body)?.mal)
}

/// External-site ids Kitsu's mappings carry for one anime. Tracker
/// id-resolution needs more than the MAL id: shows Kitsu hasn't
/// MAL-mapped yet (fresh seasonal titles) often already carry the
/// direct `anilist/anime` mapping, which is enough to reach both
/// providers (AniList directly, MAL via AniList's `idMal`).
///
/// Serialized in the body of the `kitsu:external-ids:v3:k<id>` cache
/// row ([`crate::commands::external_ids`]); a field added or renamed
/// here moves that key's version.
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct ExternalIds {
    /// `myanimelist/anime` mapping, when present.
    pub mal: Option<u32>,
    /// `anilist/anime` mapping, when present.
    pub anilist: Option<u32>,
}

/// Extract every tracker-relevant mapping from a Kitsu
/// `/anime/:id?include=mappings` payload in one pass
/// ([`parse_mappings`]'s ids).
///
/// # Errors
/// Returns [`AniError::ParseFailed`] when the body isn't valid
/// JSON:API for an anime resource.
pub fn parse_external_ids_from_mappings(body: &[u8]) -> Result<ExternalIds> {
    Ok(parse_mappings(body)?.ids)
}

#[path = "kitsu_mappings.rs"]
mod mappings;
pub use mappings::{parse_mappings, KitsuMappings};

/// Parse `{ "data": [...] }` into a list of episodes. Used for
/// `/anime/:id/episodes`.
///
/// Filters out placeholder entries Kitsu pre-registers for ongoing
/// shows: rows where both canonical_title and airdate are absent
/// (null or empty). One Piece reports meta.count: 1387 in the API
/// but only ~1106 of those have actual data — the rest are empty
/// future-slot pads that would otherwise blow out the UI's
/// pagination total.
///
/// # Errors
/// Returns [`AniError::ParseFailed`] when the body isn't valid JSON:API
/// for an episode collection.
pub fn parse_episodes_response(body: &[u8]) -> Result<Vec<KitsuEpisode>> {
    Ok(parse_episodes_page(body)?.episodes)
}

/// One of Kitsu's pages of an anime's episodes.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EpisodesPage {
    /// The page's episodes: Kitsu's rows less the placeholders
    /// [`parse_episodes_response`] drops.
    pub episodes: Vec<KitsuEpisode>,
    /// How many rows Kitsu served on the page, the dropped ones
    /// counted. Fewer than were asked for is how Kitsu's list is seen
    /// to end, and the count of `episodes` cannot stand in for it: a
    /// dropped row makes a full page look short.
    pub served: usize,
}

/// [`parse_episodes_response`], with how many rows Kitsu served.
///
/// # Errors
/// As [`parse_episodes_response`].
pub fn parse_episodes_page(body: &[u8]) -> Result<EpisodesPage> {
    let parsed: ApiList<EpisodeResource> =
        serde_json::from_slice(body).map_err(|e| AniError::ParseFailed {
            detail: format!("kitsu episodes parse: {e}"),
        })?;
    let served = parsed.data.len();
    let episodes = parsed
        .data
        .into_iter()
        .map(into_episode)
        .filter(is_real_episode)
        .collect();
    Ok(EpisodesPage { episodes, served })
}

/// Drop placeholder rows: an episode is "real" if it has at least
/// a non-empty title or a non-empty airdate. Used to peel off the
/// trailing future-slot pads in Kitsu's episodes endpoint.
fn is_real_episode(ep: &KitsuEpisode) -> bool {
    let has_title = ep
        .canonical_title
        .as_deref()
        .map(|s| !s.trim().is_empty())
        .unwrap_or(false);
    let has_airdate = ep
        .airdate
        .as_deref()
        .map(|s| !s.trim().is_empty())
        .unwrap_or(false);
    has_title || has_airdate
}

// --- Async client --------------------------------------------------------

/// Async wrapper around `reqwest::Client` that handles Kitsu's URL shape.
#[derive(Debug, Clone)]
pub struct KitsuClient {
    http: reqwest::Client,
    base: String,
}

impl KitsuClient {
    /// Build a client pointing at the live Kitsu API.
    #[must_use]
    pub fn new(http: reqwest::Client) -> Self {
        Self::with_base(http, KITSU_BASE)
    }

    /// Build a client pointing at an arbitrary base URL (e.g. wiremock).
    pub fn with_base(http: reqwest::Client, base: impl Into<String>) -> Self {
        Self {
            http,
            base: base.into(),
        }
    }

    /// Search for anime by free-text. `limit` caps `page[size]`.
    ///
    /// # Errors
    /// - [`AniError::Upstream`] on non-2xx HTTP response.
    /// - [`AniError::Network`] on transport failure.
    /// - [`AniError::ParseFailed`] on malformed JSON:API.
    pub async fn search(&self, query: &str, limit: u8) -> Result<Vec<KitsuAnimeRef>> {
        Ok(self.search_page(query, limit, 0).await?.hits)
    }

    /// One page of a free-text search: the page of `limit` hits that
    /// starts at `offset`, or the one `offset` falls in.
    ///
    /// Kitsu is asked by `page[number]`, not `page[offset]`: its text
    /// search reads an offset a page late (0 and 20 both answer the
    /// first page), so the last page of a query was never reached.
    ///
    /// # Errors
    /// Same as [`Self::search`].
    pub async fn search_page(
        &self,
        query: &str,
        limit: u8,
        offset: u32,
    ) -> Result<KitsuSearchPage> {
        self.search_page_ordered(query, limit, offset, SearchOrder::Relevance)
            .await
    }

    /// [`Self::search_page`] in `order`.
    ///
    /// # Errors
    /// Same as [`Self::search`].
    pub async fn search_page_ordered(
        &self,
        query: &str,
        limit: u8,
        offset: u32,
        order: SearchOrder,
    ) -> Result<KitsuSearchPage> {
        let limit = limit.max(1);
        let size = u32::from(limit);
        let index = offset / size;
        let resp = self
            .http
            .get(format!("{}/anime", self.base))
            .header(reqwest::header::ACCEPT, "application/vnd.api+json")
            .query(&[
                ("filter[text]", search_text(query)),
                ("page[size]", size.to_string()),
                ("page[number]", (index + 1).to_string()),
                ("fields[anime]", ANIME_FIELDS.to_string()),
            ])
            .query(
                &order
                    .kitsu_sort()
                    .map(|s| vec![("sort", s)])
                    .unwrap_or_default(),
            )
            .send()
            .await
            .map_err(|_| AniError::Network)?;
        if !resp.status().is_success() {
            return Err(AniError::Upstream {
                status: resp.status().as_u16(),
            });
        }
        let body = resp.bytes().await.map_err(|_| AniError::Network)?;
        parse_search_page(&body, index * size, limit)
    }

    /// Currently-airing anime sorted by user count descending — the
    /// trending list's fallback when no AniList trending list was ever
    /// kept. `limit` caps
    /// `page[limit]`.
    ///
    /// # Errors
    /// Same as [`Self::search`].
    pub async fn currently_airing_by_user_count(&self, limit: u8) -> Result<Vec<KitsuAnimeRef>> {
        self.list(&[
            ("filter[status]", "current".to_string()),
            ("sort", "-userCount".to_string()),
            ("page[limit]", limit.to_string()),
            ("fields[anime]", ANIME_FIELDS.to_string()),
        ])
        .await
    }

    /// Every tracker-relevant external id for a Kitsu anime, from one
    /// `/anime/:id?include=mappings` round-trip: the MAL id (aniskip
    /// and the MAL account key on it) and the `anilist/anime` mapping,
    /// which tracker id-resolution falls back to when the MAL mapping
    /// is missing (fresh seasonal shows). Commands read it through
    /// [`crate::commands::external_ids::external_ids_for`].
    ///
    /// # Errors
    /// - [`AniError::Upstream`] on non-2xx HTTP.
    /// - [`AniError::Network`] on transport failure.
    /// - [`AniError::ParseFailed`] on malformed JSON:API.
    pub async fn external_ids_for_kitsu_id(&self, kitsu_id: &str) -> Result<ExternalIds> {
        Ok(self.mappings_for_kitsu_id(kitsu_id).await?.ids)
    }

    /// [`Self::external_ids_for_kitsu_id`]'s answer with whether Kitsu
    /// has a cover for the anime, from the same request.
    ///
    /// # Errors
    /// As [`Self::external_ids_for_kitsu_id`].
    pub async fn mappings_for_kitsu_id(&self, kitsu_id: &str) -> Result<KitsuMappings> {
        // Kitsu's /mappings endpoint rejects filter[itemType] /
        // filter[itemId] (returns "Filter not allowed"). Walk the
        // anime resource's included mappings array instead — one
        // round-trip, the field projection keeps the payload tiny.
        let resp = self
            .http
            .get(format!("{}/anime/{kitsu_id}", self.base))
            .header(reqwest::header::ACCEPT, "application/vnd.api+json")
            .query(&[
                ("include", "mappings".to_string()),
                ("fields[anime]", "canonicalTitle,coverImage".to_string()),
                ("fields[mappings]", "externalSite,externalId".to_string()),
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
        parse_mappings(&body)
    }

    /// Look up the Kitsu anime that maps to a given MyAnimeList id.
    /// Returns `None` when Kitsu has no mapping for the supplied id
    /// (e.g. AniList lists a show MAL doesn't, or MAL has it but
    /// Kitsu hasn't catalogued it).
    ///
    /// One round-trip — `?include=item` makes Kitsu inline the full
    /// anime resource in the response's `included` array, so we
    /// don't need a follow-up `/anime/:id` fetch.
    ///
    /// # Errors
    /// - [`AniError::Upstream`] on non-2xx HTTP.
    /// - [`AniError::Network`] on transport failure.
    /// - [`AniError::ParseFailed`] on malformed JSON:API.
    pub async fn lookup_by_mal_id(&self, mal_id: u32) -> Result<Option<KitsuAnimeRef>> {
        self.lookup_by_external_id("myanimelist/anime", mal_id)
            .await
    }

    /// Mirror of [`Self::lookup_by_mal_id`] for the `anilist/anime`
    /// external site — finds the Kitsu anime for a known AniList id.
    /// The Watch-Later bridge falls back to it for shows Kitsu hasn't
    /// MAL-mapped yet (fresh seasonal titles): the tracker entry's MAL
    /// id can't be looked up directly, but AniList's id can.
    ///
    /// # Errors
    /// - [`AniError::Upstream`] on non-2xx HTTP.
    /// - [`AniError::Network`] on transport failure.
    /// - [`AniError::ParseFailed`] on malformed JSON:API.
    pub async fn lookup_by_anilist_id(&self, anilist_id: u32) -> Result<Option<KitsuAnimeRef>> {
        self.lookup_by_external_id("anilist/anime", anilist_id)
            .await
    }

    /// Shared `/mappings?filter[externalSite]=<site>` fetch behind the
    /// per-site lookups above. `?include=item` inlines the full anime
    /// resource so no follow-up `/anime/:id` call is needed.
    async fn lookup_by_external_id(
        &self,
        site: &str,
        external_id: u32,
    ) -> Result<Option<KitsuAnimeRef>> {
        let resp = self
            .http
            .get(format!("{}/mappings", self.base))
            .header(reqwest::header::ACCEPT, "application/vnd.api+json")
            .query(&[
                ("filter[externalSite]", site.to_string()),
                ("filter[externalId]", external_id.to_string()),
                ("include", "item".to_string()),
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
        parse_mappings_response(&body)
    }

    /// Top-rated anime above the noise floor (averageRating ≥ 70/100).
    ///
    /// # Errors
    /// Same as [`Self::search`].
    pub async fn top_rated(&self, limit: u8) -> Result<Vec<KitsuAnimeRef>> {
        self.list(&[
            ("filter[averageRating]", "70..".to_string()),
            ("sort", "-averageRating".to_string()),
            ("page[limit]", limit.to_string()),
            ("fields[anime]", ANIME_FIELDS.to_string()),
        ])
        .await
    }

    async fn list(&self, params: &[(&str, String)]) -> Result<Vec<KitsuAnimeRef>> {
        let resp = self
            .http
            .get(format!("{}/anime", self.base))
            .header(reqwest::header::ACCEPT, "application/vnd.api+json")
            .query(params)
            .send()
            .await
            .map_err(|_| AniError::Network)?;
        if !resp.status().is_success() {
            return Err(AniError::Upstream {
                status: resp.status().as_u16(),
            });
        }
        let body = resp.bytes().await.map_err(|_| AniError::Network)?;
        parse_search_response(&body)
    }

    /// Fetch a page of episodes for an anime, sorted by absolute number
    /// ascending. `page` is 1-based; the Kitsu offset is computed as
    /// `(page - 1) * limit`.
    ///
    /// # Errors
    /// Same as [`Self::search`] / [`Self::anime_detail`].
    pub async fn episodes(
        &self,
        anime_id: &str,
        page: u32,
        limit: u8,
    ) -> Result<Vec<KitsuEpisode>> {
        Ok(self.episodes_page(anime_id, page, limit).await?.episodes)
    }

    /// [`Self::episodes`], with how many rows Kitsu served on the
    /// page.
    ///
    /// # Errors
    /// As [`Self::episodes`].
    pub async fn episodes_page(
        &self,
        anime_id: &str,
        page: u32,
        limit: u8,
    ) -> Result<EpisodesPage> {
        let offset = page.saturating_sub(1).saturating_mul(u32::from(limit));
        let resp = self
            .http
            .get(format!("{}/anime/{}/episodes", self.base, anime_id))
            .header(reqwest::header::ACCEPT, "application/vnd.api+json")
            .query(&[
                ("page[limit]", limit.to_string()),
                ("page[offset]", offset.to_string()),
                ("fields[episodes]", EPISODE_FIELDS.to_string()),
                ("sort", "number".to_string()),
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
        parse_episodes_page(&body)
    }

    /// Fetch a single anime by Kitsu id.
    ///
    /// # Errors
    /// Same as [`Self::search`].
    pub async fn anime_detail(&self, id: &str) -> Result<KitsuAnimeRef> {
        let resp = self
            .http
            .get(format!("{}/anime/{}", self.base, id))
            .header(reqwest::header::ACCEPT, "application/vnd.api+json")
            .query(&[("fields[anime]", ANIME_FIELDS.to_string())])
            .send()
            .await
            .map_err(|_| AniError::Network)?;
        if !resp.status().is_success() {
            return Err(AniError::Upstream {
                status: resp.status().as_u16(),
            });
        }
        let body = resp.bytes().await.map_err(|_| AniError::Network)?;
        parse_anime_response(&body)
    }

    /// Look up an anime by its slug — Kitsu's URL-stable identifier.
    /// Used as a fallback when the text search doesn't include a known
    /// sequel in its results (Kitsu's `filter[text]` ranks the most-
    /// popular sibling above all alternates and sometimes drops them
    /// from the page entirely; see Stone Ocean Part 2).
    ///
    /// Returns `Ok(None)` when no entry matches the slug; `Err` only
    /// for upstream / network / parse failures.
    ///
    /// # Errors
    /// Same as [`Self::search`].
    pub async fn anime_by_slug(&self, slug: &str) -> Result<Option<KitsuAnimeRef>> {
        let resp = self
            .http
            .get(format!("{}/anime", self.base))
            .header(reqwest::header::ACCEPT, "application/vnd.api+json")
            .query(&[
                ("filter[slug]", slug.to_string()),
                ("page[limit]", "1".to_string()),
                ("fields[anime]", ANIME_FIELDS.to_string()),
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
        let hits = parse_search_response(&body)?;
        Ok(hits.into_iter().next())
    }
}

#[path = "kitsu_mapped.rs"]
mod mapped;
pub use mapped::KitsuMapped;
#[path = "kitsu_adult.rs"]
mod adult;
pub use adult::{drop_nsfw, is_nsfw};
#[cfg(test)]
#[path = "kitsu_adult_test.rs"]
mod adult_tests;
#[cfg(test)]
#[path = "kitsu_episodes_page_test.rs"]
mod episodes_page_tests;
#[path = "kitsu_relations.rs"]
mod relations;
pub use relations::{
    parse_relationships_response, KitsuRelation, KitsuRelations, RELATIONS_PAGE_LIMIT,
};
#[path = "kitsu_franchise_read.rs"]
mod franchise_read;
pub use franchise_read::{
    listing_complete, more_pages, parse_franchise_page, Artwork, FranchiseEntry, FranchiseListing,
    FranchisePage, FranchiseRead, FranchiseRelation, FRANCHISE_ANIME_FIELDS, FRANCHISE_MAX_PAGES,
    FRANCHISE_PAGE_LIMIT,
};

#[cfg(test)]
mod tests {
    use super::*;

    const SEARCH_FIXTURE: &[u8] =
        include_bytes!("../../../tests/fixtures/kitsu/search_one_piece.json");
    const DETAIL_FIXTURE: &[u8] =
        include_bytes!("../../../tests/fixtures/kitsu/anime_one_piece_detail.json");
    const NULL_COVER_FIXTURE: &[u8] =
        include_bytes!("../../../tests/fixtures/kitsu/anime_null_cover_detail.json");
    const EPISODES_FIXTURE: &[u8] =
        include_bytes!("../../../tests/fixtures/kitsu/episodes_one_piece.json");

    #[test]
    fn parse_search_returns_all_hits_with_canonical_titles() {
        let hits = parse_search_response(SEARCH_FIXTURE).expect("parses");
        assert_eq!(hits.len(), 5, "fixture has 5 search results");
        // First result is anime/12 = One Piece (canonical).
        let first = &hits[0];
        assert_eq!(first.id, "12");
        assert_eq!(first.canonical_title, "One Piece");
        assert_eq!(first.subtype.as_deref(), Some("TV"));
        assert_eq!(first.status.as_deref(), Some("current"));
    }

    #[test]
    fn parse_search_extracts_abbreviated_titles() {
        // Kitsu carries romanized mashup aliases under `abbreviatedTitles`
        // (separate from the localized `titles` map). For some shows —
        // Yu-Gi-Oh! 5D's — one of these is the ONLY string the provider's
        // fuzzy search resolves to the right series, so the resolver needs
        // them as fallback queries. Parse them through to the ref.
        let body = r#"{"data":[
            {"id":"1","type":"anime","attributes":{"canonicalTitle":"Yu☆Gi☆Oh! 5D's","abbreviatedTitles":["Yuu Gi Ou: Duel Monsters 5DS","Yugioh 5 D's"]}}
        ]}"#;
        let hits = parse_search_response(body.as_bytes()).expect("parses");
        assert_eq!(
            hits[0].abbreviated_titles,
            vec!["Yuu Gi Ou: Duel Monsters 5DS", "Yugioh 5 D's"],
            "abbreviatedTitles must flow through to the ref",
        );
    }

    #[test]
    fn parse_search_defaults_abbreviated_titles_to_empty_when_absent_or_null() {
        // Most entries omit the key entirely; some send `null`. Both must
        // degrade to an empty list so consumers never have to guard it.
        let absent = br#"{"data":[{"id":"1","type":"anime","attributes":{"canonicalTitle":"X"}}]}"#;
        let null = br#"{"data":[{"id":"2","type":"anime","attributes":{"canonicalTitle":"Y","abbreviatedTitles":null}}]}"#;
        assert!(
            parse_search_response(absent).expect("parses")[0]
                .abbreviated_titles
                .is_empty(),
            "missing abbreviatedTitles -> empty",
        );
        assert!(
            parse_search_response(null).expect("parses")[0]
                .abbreviated_titles
                .is_empty(),
            "null abbreviatedTitles -> empty",
        );
    }

    #[test]
    fn parse_search_drops_music_subtype_entries() {
        // Search never offers a music video (the YOASOBI "Idol" MV
        // etc.): Kitsu lists far more than the provider serves (see
        // `is_music_subtype`). A `subtype == "music"` hit must not appear
        // in ANY list surface — search, trending, and top-rated all route
        // through here.
        let body = br#"{"data":[
            {"id":"1","type":"anime","attributes":{"canonicalTitle":"Real Show","subtype":"TV"}},
            {"id":"2","type":"anime","attributes":{"canonicalTitle":"Idol","subtype":"music"}}
        ]}"#;
        let hits = parse_search_response(body).expect("parses");
        assert_eq!(hits.len(), 1, "the music entry must be filtered out");
        assert_eq!(hits[0].id, "1");
        assert!(
            !hits.iter().any(|h| h.subtype.as_deref() == Some("music")),
            "no music-subtype entry may survive",
        );
    }

    fn ref_with(id: &str, subtype: Option<&str>) -> KitsuAnimeRef {
        KitsuAnimeRef {
            id: id.into(),
            canonical_title: id.into(),
            titles: HashMap::new(),
            abbreviated_titles: Vec::new(),
            slug: None,
            synopsis: None,
            start_date: None,
            end_date: None,
            episode_count: None,
            average_rating: None,
            subtype: subtype.map(|s| s.into()),
            status: None,
            age_rating: None,
            popularity_rank: None,
            poster_image: None,
            anilist_banner: None,
            cover_image: None,
        }
    }

    #[test]
    fn drop_music_removes_only_music_subtype_entries() {
        // The serving layer (cache hits included) routes every Kitsu list
        // through drop_music so a music video can't reach the UI even from
        // a list that was cached BEFORE the filter existed — search /
        // trending / top-rated all deserialize cached bodies without
        // re-parsing, so parse-time filtering alone leaves stale caches
        // poisoned. drop_music drops `music` (any case) and keeps the rest,
        // including entries with no subtype.
        let kept = drop_music(vec![
            ref_with("1", Some("TV")),
            ref_with("2", Some("music")),
            ref_with("3", None),
            ref_with("4", Some("Music")),
            ref_with("5", Some("movie")),
        ]);
        assert_eq!(
            kept.iter().map(|r| r.id.as_str()).collect::<Vec<_>>(),
            vec!["1", "3", "5"],
        );
    }

    #[test]
    fn parse_search_surfaces_titles_map_with_localized_variants() {
        // Kitsu serves `attributes.titles: { en, en_jp, ja_jp[, en_us] }`
        // alongside `canonicalTitle`. The play flow needs the romanized
        // (`en_jp`) variant to retry provider searches when the canonical
        // (often English) title doesn't appear in the provider's index —
        // Stone Ocean Part 6 reproduces this. Without the titles map
        // surfaced on the public ref, the retry has nothing to fall back
        // to and the user sees an empty results list.
        let hits = parse_search_response(SEARCH_FIXTURE).expect("parses");
        let one_piece = &hits[0];
        assert_eq!(
            one_piece.titles.get("en").map(String::as_str),
            Some("One Piece")
        );
        assert_eq!(
            one_piece.titles.get("en_jp").map(String::as_str),
            Some("One Piece")
        );
        assert_eq!(
            one_piece.titles.get("ja_jp").map(String::as_str),
            Some("ONE PIECE")
        );
    }

    #[test]
    fn parse_search_decodes_average_rating_string_into_f32() {
        let hits = parse_search_response(SEARCH_FIXTURE).expect("parses");
        let one_piece = &hits[0];
        // "83.98" on the wire → f32 in our type.
        let r = one_piece.average_rating.expect("rating present");
        assert!((r - 83.98).abs() < 0.01, "got {r}");
    }

    #[test]
    fn parse_search_handles_null_cover_image() {
        let hits = parse_search_response(SEARCH_FIXTURE).expect("parses");
        // anime/13623 in this fixture has coverImage: null.
        let null_cover = hits
            .iter()
            .find(|h| h.id == "13623")
            .expect("13623 is in fixture");
        assert!(
            null_cover.cover_image.is_none(),
            "null cover deserializes to None, got {:?}",
            null_cover.cover_image
        );
        // Poster image is still present.
        assert!(
            null_cover.poster_image.is_some(),
            "poster present even when cover is null"
        );
    }

    #[test]
    fn parse_search_extracts_poster_and_cover_urls_when_present() {
        let hits = parse_search_response(SEARCH_FIXTURE).expect("parses");
        let one_piece = &hits[0];
        let poster = one_piece.poster_image.as_ref().expect("poster present");
        let cover = one_piece.cover_image.as_ref().expect("cover present");
        assert!(poster
            .large
            .as_deref()
            .unwrap_or("")
            .starts_with("https://media.kitsu.app/"));
        assert!(cover
            .large
            .as_deref()
            .unwrap_or("")
            .starts_with("https://media.kitsu.app/"));
        // Cover has no `medium` key — KitsuCoverImage has no medium field,
        // so this is enforced at the type level. Sanity:
        let json = serde_json::to_value(cover).unwrap();
        assert!(json.get("medium").is_none());
    }

    #[test]
    fn parse_anime_detail_decodes_single_resource() {
        let detail = parse_anime_response(DETAIL_FIXTURE).expect("parses");
        assert_eq!(detail.id, "12");
        assert_eq!(detail.canonical_title, "One Piece");
        assert!(
            detail.synopsis.as_deref().unwrap_or("").len() > 100,
            "synopsis is real text"
        );
        assert_eq!(detail.start_date.as_deref(), Some("1999-10-20"));
    }

    #[test]
    fn parse_anime_detail_with_null_cover_returns_none_for_cover() {
        let detail = parse_anime_response(NULL_COVER_FIXTURE).expect("parses");
        assert!(detail.cover_image.is_none(), "null cover → None");
        assert!(detail.poster_image.is_some(), "poster still present");
    }

    #[test]
    fn parse_search_rejects_non_jsonapi_body() {
        let r = parse_search_response(b"<html>not json</html>");
        assert!(matches!(r, Err(AniError::ParseFailed { .. })));
    }

    #[test]
    fn parse_search_rejects_data_object_when_expecting_array() {
        let body = br#"{"data":{"id":"12","attributes":{}}}"#;
        let r = parse_search_response(body);
        assert!(matches!(r, Err(AniError::ParseFailed { .. })));
    }

    #[test]
    fn parse_anime_detail_rejects_data_array_when_expecting_object() {
        let body = br#"{"data":[]}"#;
        let r = parse_anime_response(body);
        assert!(matches!(r, Err(AniError::ParseFailed { .. })));
    }

    #[test]
    fn parse_episodes_returns_all_with_canonical_titles() {
        let eps = parse_episodes_response(EPISODES_FIXTURE).expect("parses");
        assert_eq!(eps.len(), 12, "fixture has 12 episodes");
        let first = &eps[0];
        assert_eq!(first.id, "103482");
        assert_eq!(first.number, Some(1));
        assert_eq!(first.season_number, Some(1));
        assert_eq!(first.length, Some(24));
        assert_eq!(first.airdate.as_deref(), Some("1999-10-20"));
        assert!(first
            .canonical_title
            .as_deref()
            .unwrap_or("")
            .contains("King of the Pirates"));
    }

    #[test]
    fn parse_episodes_extracts_thumbnail_original_when_present() {
        let eps = parse_episodes_response(EPISODES_FIXTURE).expect("parses");
        let first = &eps[0];
        let thumb = first.thumbnail.as_ref().expect("thumbnail present");
        let url = thumb.original.as_deref().unwrap_or_default();
        assert!(
            url.starts_with("https://media.kitsu.app/"),
            "thumbnail.original is a Kitsu CDN URL: {url}"
        );
    }

    #[test]
    fn parse_episodes_handles_null_thumbnail_gracefully() {
        let body = br#"{"data":[{"id":"1","type":"episodes","attributes":{"canonicalTitle":"x","number":1,"thumbnail":null}}]}"#;
        let eps = parse_episodes_response(body).expect("parses");
        assert_eq!(eps.len(), 1);
        assert!(eps[0].thumbnail.is_none());
    }

    #[test]
    fn parse_episodes_rejects_non_jsonapi_body() {
        let r = parse_episodes_response(b"<html>not json</html>");
        assert!(matches!(r, Err(AniError::ParseFailed { .. })));
    }

    #[test]
    fn parse_episodes_drops_placeholder_entries_without_title_or_airdate() {
        // Kitsu pre-registers future episode slots for ongoing shows
        // (e.g. One Piece reports 1387 entries, but only ~1106 have
        // any data — the rest are empty rows with null title and null
        // airdate). Those should be filtered out at parse time so
        // pagination, episode_count, and the UI all see the real
        // count, not Kitsu's pre-allocation.
        let body = br#"{"data":[
            {"id":"1","type":"episodes","attributes":{"canonicalTitle":"Real ep","number":1,"airdate":"2020-01-01"}},
            {"id":"2","type":"episodes","attributes":{"canonicalTitle":null,"number":2,"airdate":null}},
            {"id":"3","type":"episodes","attributes":{"canonicalTitle":"","number":3,"airdate":""}},
            {"id":"4","type":"episodes","attributes":{"canonicalTitle":"Title only","number":4,"airdate":null}},
            {"id":"5","type":"episodes","attributes":{"canonicalTitle":null,"number":5,"airdate":"2020-02-01"}}
        ]}"#;
        let eps = parse_episodes_response(body).expect("parses");
        // 1 (real), 4 (title only), 5 (airdate only) survive.
        // 2, 3 are placeholders (no title AND no airdate).
        assert_eq!(eps.len(), 3, "placeholder rows filtered");
        let nums: Vec<_> = eps.iter().filter_map(|e| e.number).collect();
        assert_eq!(nums, vec![1, 4, 5]);
    }

    #[test]
    fn deserialize_optional_f32_string_handles_null_empty_and_invalid() {
        // Helper for testing the custom deserializer in isolation via a wrapper struct.
        #[derive(Deserialize)]
        struct W {
            #[serde(default, deserialize_with = "deserialize_optional_f32_string")]
            v: Option<f32>,
        }
        let none: W = serde_json::from_str(r#"{"v":null}"#).unwrap();
        assert_eq!(none.v, None);
        let empty: W = serde_json::from_str(r#"{"v":""}"#).unwrap();
        assert_eq!(empty.v, None);
        let some: W = serde_json::from_str(r#"{"v":"7.5"}"#).unwrap();
        assert!((some.v.unwrap() - 7.5).abs() < 1e-6);
        let bad: std::result::Result<W, _> = serde_json::from_str(r#"{"v":"not-a-number"}"#);
        assert!(bad.is_err());
    }

    // — Mappings (lookup by MAL id) ───────────────────────────────────
    //
    // Real shape lifted from a live probe of /mappings?filter[…]=…&
    // include=item for One Piece (mal_id=21 → kitsu_id=12). The
    // included array carries the same anime resource shape as a
    // single /anime/:id detail call.
    const MAPPINGS_HIT_FIXTURE: &str = r##"{
        "data": [{
            "id": "1175",
            "type": "mappings",
            "attributes": {
                "externalSite": "myanimelist/anime",
                "externalId": "21"
            },
            "relationships": {
                "item": { "data": { "type": "anime", "id": "12" } }
            }
        }],
        "included": [{
            "id": "12",
            "type": "anime",
            "attributes": {
                "canonicalTitle": "One Piece",
                "titles": { "en": "One Piece", "en_jp": "One Piece", "ja_jp": "ONE PIECE" },
                "slug": "one-piece",
                "synopsis": "Pirate adventures.",
                "startDate": "1999-10-20",
                "endDate": null,
                "episodeCount": null,
                "averageRating": "83.98",
                "subtype": "TV",
                "status": "current",
                "ageRating": "PG",
                "popularityRank": 25,
                "posterImage": null,
                "coverImage": null
            }
        }]
    }"##;

    const MAPPINGS_EMPTY_FIXTURE: &str = r#"{
        "data": [],
        "included": []
    }"#;

    #[test]
    fn parse_mappings_returns_anime_when_included_carries_it() {
        let r = parse_mappings_response(MAPPINGS_HIT_FIXTURE.as_bytes()).expect("parses");
        let anime = r.expect("mapping found");
        assert_eq!(anime.id, "12");
        assert_eq!(anime.canonical_title, "One Piece");
        assert_eq!(anime.status.as_deref(), Some("current"));
    }

    #[test]
    fn parse_mappings_drops_music_subtype() {
        // The MAL→Kitsu bridge (lookup_by_mal_id) feeds both the AniList
        // trending feed and the Watch Later rail. A Plan-to-Watch MAL entry
        // mapping to a Kitsu `subtype: music` item must not surface there —
        // no list surface offers a music video (see `is_music_subtype`) —
        // so the mappings parser returns None for it (every card bridge
        // resolves its id here; the episode map's lookup in `kitsu_mapped` drops
        // music on its own).
        let body = br#"{"data":[{"type":"mappings","relationships":{"item":{"data":{"id":"42","type":"anime"}}}}],
            "included":[{"id":"42","type":"anime","attributes":{"canonicalTitle":"Idol","subtype":"music"}}]}"#;
        assert!(parse_mappings_response(body).expect("parses").is_none());
    }

    #[test]
    fn parse_mappings_returns_none_when_data_is_empty() {
        let r = parse_mappings_response(MAPPINGS_EMPTY_FIXTURE.as_bytes()).expect("parses");
        assert!(r.is_none());
    }

    #[test]
    fn parse_mappings_fails_when_the_mapped_anime_is_not_included() {
        // A mapping names its anime, and the lookup asks for it to be
        // included: one left out says nothing of the show, so the
        // reply is no answer rather than "no match", which callers keep
        // as a dead end.
        let body = r##"{
            "data": [{
                "id": "1175",
                "type": "mappings",
                "attributes": { "externalSite": "myanimelist/anime", "externalId": "21" },
                "relationships": { "item": { "data": { "type": "anime", "id": "12" } } }
            }]
        }"##;
        assert!(matches!(
            parse_mappings_response(body.as_bytes()),
            Err(AniError::ParseFailed { .. })
        ));
        let with_others = r##"{
            "data": [{
                "id": "1175",
                "type": "mappings",
                "relationships": { "item": { "data": { "type": "anime", "id": "12" } } }
            }],
            "included": [{"id":"13","type":"anime","attributes":{"canonicalTitle":"Other"}}]
        }"##;
        assert!(parse_mappings_response(with_others.as_bytes()).is_err());
    }

    #[test]
    fn parse_mappings_rejects_garbage() {
        let r = parse_mappings_response(b"<html>nope</html>");
        assert!(matches!(r, Err(AniError::ParseFailed { .. })));
    }

    #[tokio::test]
    async fn lookup_by_mal_id_hits_the_right_endpoint() {
        let server = wiremock::MockServer::start().await;
        wiremock::Mock::given(wiremock::matchers::method("GET"))
            .and(wiremock::matchers::path("/mappings"))
            .and(wiremock::matchers::query_param(
                "filter[externalSite]",
                "myanimelist/anime",
            ))
            .and(wiremock::matchers::query_param("filter[externalId]", "21"))
            .and(wiremock::matchers::query_param("include", "item"))
            .respond_with(
                wiremock::ResponseTemplate::new(200)
                    .insert_header("content-type", "application/vnd.api+json")
                    .set_body_string(MAPPINGS_HIT_FIXTURE),
            )
            .mount(&server)
            .await;

        let client = KitsuClient::with_base(reqwest::Client::new(), server.uri());
        let r = client.lookup_by_mal_id(21).await.expect("ok");
        let anime = r.expect("found");
        assert_eq!(anime.id, "12");
        assert_eq!(anime.canonical_title, "One Piece");
    }

    #[tokio::test]
    async fn lookup_by_mal_id_returns_none_for_unmapped_show() {
        let server = wiremock::MockServer::start().await;
        wiremock::Mock::given(wiremock::matchers::method("GET"))
            .and(wiremock::matchers::path("/mappings"))
            .respond_with(
                wiremock::ResponseTemplate::new(200).set_body_string(MAPPINGS_EMPTY_FIXTURE),
            )
            .mount(&server)
            .await;

        let client = KitsuClient::with_base(reqwest::Client::new(), server.uri());
        let r = client.lookup_by_mal_id(99999999).await.expect("ok");
        assert!(r.is_none());
    }

    #[tokio::test]
    async fn lookup_by_mal_id_propagates_5xx() {
        let server = wiremock::MockServer::start().await;
        wiremock::Mock::given(wiremock::matchers::method("GET"))
            .respond_with(wiremock::ResponseTemplate::new(503))
            .mount(&server)
            .await;
        let client = KitsuClient::with_base(reqwest::Client::new(), server.uri());
        let err = client.lookup_by_mal_id(21).await.unwrap_err();
        assert!(matches!(err, AniError::Upstream { status: 503 }));
    }

    // Yani Neko's real mapping shape (Kitsu 50551): anilist/anime only,
    // no MAL mapping yet — the case that motivated ExternalIds.
    const MAPPINGS_ANILIST_ONLY_BODY: &str = r#"{
        "data": { "id": "50551", "type": "anime", "attributes": { "canonicalTitle": "Yani Neko" } },
        "included": [{
            "id": "1",
            "type": "mappings",
            "attributes": { "externalSite": "anilist/anime", "externalId": "207141" }
        }]
    }"#;

    const MAPPINGS_BOTH_SITES_BODY: &str = r#"{
        "data": { "id": "12", "type": "anime", "attributes": { "canonicalTitle": "One Piece" } },
        "included": [
            { "id": "1", "type": "mappings", "attributes": { "externalSite": "anilist/anime", "externalId": "21" } },
            { "id": "2", "type": "mappings", "attributes": { "externalSite": "myanimelist/anime", "externalId": "21" } },
            { "id": "3", "type": "mappings", "attributes": { "externalSite": "anilist/manga", "externalId": "30013" } }
        ]
    }"#;

    #[test]
    fn parse_external_ids_extracts_mal_and_anilist() {
        let ids =
            parse_external_ids_from_mappings(MAPPINGS_BOTH_SITES_BODY.as_bytes()).expect("parses");
        assert_eq!(
            ids,
            ExternalIds {
                mal: Some(21),
                anilist: Some(21),
            }
        );
    }

    #[test]
    fn parse_external_ids_reads_anilist_when_mal_mapping_absent() {
        let ids = parse_external_ids_from_mappings(MAPPINGS_ANILIST_ONLY_BODY.as_bytes())
            .expect("parses");
        assert_eq!(
            ids,
            ExternalIds {
                mal: None,
                anilist: Some(207141),
            }
        );
    }

    #[test]
    fn parse_external_ids_ignores_non_anime_sites_and_non_numeric_ids() {
        let body = r#"{
            "data": { "id": "7", "type": "anime" },
            "included": [
                { "id": "1", "type": "mappings", "attributes": { "externalSite": "anilist/manga", "externalId": "5" } },
                { "id": "2", "type": "mappings", "attributes": { "externalSite": "anilist/anime", "externalId": "not-a-number" } },
                { "id": "3", "type": "mappings", "attributes": { "externalSite": "thetvdb/series", "externalId": "8" } }
            ]
        }"#;
        let ids = parse_external_ids_from_mappings(body.as_bytes()).expect("parses");
        assert_eq!(ids, ExternalIds::default());
    }

    #[tokio::test]
    async fn external_ids_for_kitsu_id_reads_the_mappings_include() {
        let server = wiremock::MockServer::start().await;
        wiremock::Mock::given(wiremock::matchers::method("GET"))
            .and(wiremock::matchers::path("/anime/50551"))
            .and(wiremock::matchers::query_param("include", "mappings"))
            .respond_with(
                wiremock::ResponseTemplate::new(200).set_body_string(MAPPINGS_ANILIST_ONLY_BODY),
            )
            .mount(&server)
            .await;
        let client = KitsuClient::with_base(reqwest::Client::new(), server.uri());
        let ids = client.external_ids_for_kitsu_id("50551").await.expect("ok");
        assert_eq!(
            ids,
            ExternalIds {
                mal: None,
                anilist: Some(207141),
            }
        );
    }

    #[tokio::test]
    async fn lookup_by_anilist_id_hits_the_right_endpoint() {
        let server = wiremock::MockServer::start().await;
        wiremock::Mock::given(wiremock::matchers::method("GET"))
            .and(wiremock::matchers::path("/mappings"))
            .and(wiremock::matchers::query_param(
                "filter[externalSite]",
                "anilist/anime",
            ))
            .and(wiremock::matchers::query_param("filter[externalId]", "21"))
            .and(wiremock::matchers::query_param("include", "item"))
            .respond_with(
                wiremock::ResponseTemplate::new(200).set_body_string(MAPPINGS_HIT_FIXTURE),
            )
            .mount(&server)
            .await;
        let client = KitsuClient::with_base(reqwest::Client::new(), server.uri());
        let r = client.lookup_by_anilist_id(21).await.expect("ok");
        let anime = r.expect("mapping found");
        assert_eq!(anime.id, "12");
        assert_eq!(anime.canonical_title, "One Piece");
    }

    #[tokio::test]
    async fn lookup_by_anilist_id_returns_none_for_unmapped_show() {
        let server = wiremock::MockServer::start().await;
        wiremock::Mock::given(wiremock::matchers::method("GET"))
            .respond_with(
                wiremock::ResponseTemplate::new(200).set_body_string(MAPPINGS_EMPTY_FIXTURE),
            )
            .mount(&server)
            .await;
        let client = KitsuClient::with_base(reqwest::Client::new(), server.uri());
        let r = client.lookup_by_anilist_id(99_999_999).await.expect("ok");
        assert!(r.is_none());
    }

    #[tokio::test]
    async fn external_ids_for_kitsu_id_propagates_5xx() {
        let server = wiremock::MockServer::start().await;
        wiremock::Mock::given(wiremock::matchers::method("GET"))
            .respond_with(wiremock::ResponseTemplate::new(503))
            .mount(&server)
            .await;
        let client = KitsuClient::with_base(reqwest::Client::new(), server.uri());
        let err = client.external_ids_for_kitsu_id("50551").await.unwrap_err();
        assert!(matches!(err, AniError::Upstream { status: 503 }));
    }
}
