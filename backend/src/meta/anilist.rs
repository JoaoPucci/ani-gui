//! AniList GraphQL client.
//!
//! The home page's Trending Now row, the banner backfill and the id
//! lookups between AniList and MAL; airing, episode thumbnails and the
//! account live in the sibling `anilist_*` modules. AniList's
//! `TRENDING_DESC` sort follows recent activity (its `trending` value
//! counts the past hour), unlike Kitsu's `userCount` which is cumulative
//! across all time and lets evergreens like One Piece anchor the top
//! forever. The plan-doc rationale is in `requirements.md` §7 / D2.
//!
//! Read-only public queries don't require auth. AniList rate-limits
//! all clients to 30 requests/minute (per IP). With a 30-min cache
//! on the trending fetch, we use ~2 requests/hour — well under.
//!
//! Cross-references: each `Media` entry exposes `idMal`
//! (MyAnimeList id), which the home page bridges to a Kitsu id
//! through Kitsu's `mappings` endpoint to keep nav + the rest of the
//! app on Kitsu's id space.

use serde::Deserialize;

use crate::error::{AniError, Result};
use crate::meta::anilist_gate::{Ask, Purpose};

#[path = "anilist_parse.rs"]
mod parse;
pub use parse::{
    page_has_next, parse_banner_response, parse_mal_id_response, parse_media_id_response,
    parse_media_ids_recording_mal, parse_media_listed_by_mal_response, parse_trending,
};

pub(crate) const ANILIST_API: &str = "https://graphql.anilist.co";

#[path = "anilist_stand_in.rs"]
pub mod stand_in;

/// One trending anime as AniList serves it. Fields chosen to match
/// what the home-page bridge consumes: `id_mal` for the Kitsu lookup,
/// `title.user_preferred` for fallback display when the bridge
/// fails, the rest available for richer rendering when we want it.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
pub struct AniListAnimeRef {
    /// AniList's own id.
    pub id: u32,
    /// MyAnimeList id. The bridge to Kitsu — Kitsu's `mappings`
    /// endpoint accepts `filter[externalSite]=myanimelist/anime` +
    /// `filter[externalId]=<id_mal>`. May be null on shows AniList
    /// indexes but MAL doesn't (rare).
    #[serde(rename = "idMal")]
    pub id_mal: Option<u32>,
    /// Title bag — same shape as Kitsu's `titles` map but with fixed
    /// keys. `user_preferred` is the field AniList renders by default
    /// in their own UI; safe display fallback.
    pub title: AniListTitle,
    /// Cover (poster) image bag. AniList serves three pre-rendered
    /// sizes plus an extracted dominant colour for theming.
    #[serde(rename = "coverImage")]
    pub cover_image: AniListCoverImage,
    /// Single banner URL (~21:5). May be null on shows that don't
    /// have a banner uploaded; the renderer falls back to the cover
    /// in that case.
    #[serde(rename = "bannerImage")]
    pub banner_image: Option<String>,
    /// AniList airing status — `"RELEASING"`, `"FINISHED"`,
    /// `"NOT_YET_RELEASED"`, `"CANCELLED"`, `"HIATUS"`.
    pub status: Option<String>,
    /// Total announced episode count. Null on shows without a
    /// confirmed total.
    pub episodes: Option<u32>,
    /// AniList's trending score for this entry: related activity over
    /// the past hour, per AniList's schema. Higher = hotter.
    pub trending: Option<u32>,
    /// Mean rating × 100 (0..=100). Optional because not every show
    /// has enough scores to compute one.
    #[serde(rename = "averageScore")]
    pub average_score: Option<u32>,
}

/// AniList exposes four well-known title forms. `user_preferred` is
/// the one the AniList UI itself defaults to.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
pub struct AniListTitle {
    /// Latin-script transliteration of the original title (e.g.
    /// `"Shingeki no Kyojin"`). Almost always present.
    pub romaji: Option<String>,
    /// Localized English title when one exists (`"Attack on Titan"`).
    /// Often null for less-licensed shows.
    pub english: Option<String>,
    /// Native (Japanese) title in its original script.
    pub native: Option<String>,
    /// AniList's own preferred display form — picks one of the
    /// above based on the viewer's language settings on anilist.co.
    #[serde(rename = "userPreferred")]
    pub user_preferred: Option<String>,
}

/// AniList cover-image bag. Sizes from largest to smallest plus an
/// extracted dominant colour string (`"#1abbd6"` etc.) usable as a
/// theming accent.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
pub struct AniListCoverImage {
    /// Largest cover variant — used for hero / detail-page art.
    #[serde(rename = "extraLarge")]
    pub extra_large: Option<String>,
    /// Mid-size cover — used for grid cards and trending tiles.
    pub large: Option<String>,
    /// Smallest cover — used for compact lists and search snippets.
    pub medium: Option<String>,
    /// `"#rrggbb"` — already in the format CSS expects.
    pub color: Option<String>,
}

/// GraphQL query string for the trending feed. Field set is the
/// minimum the bridge + frontend need; expand here when adding new
/// surfaces. `perPage` is bound at call time.
const TRENDING_GQL: &str = "query Trending($perPage: Int!) { \
    Page(perPage: $perPage) { \
        media(type: ANIME, sort: TRENDING_DESC) { \
            id idMal \
            title { romaji english native userPreferred } \
            coverImage { extraLarge large medium color } \
            bannerImage \
            status episodes trending averageScore \
        } \
    } \
}";

/// Lightweight by-MAL-id query — used by detail-page enrichment
/// when Kitsu's coverImage is null and we need a banner fallback.
/// Smaller projection than [`TRENDING_GQL`] since the caller only
/// needs the banner URL.
pub(crate) const BANNER_BY_MAL_GQL: &str = "query BannerByMal($idMal: Int!) { \
        Media(idMal: $idMal, type: ANIME) { bannerImage } \
    }";

/// User-agent for every AniList request. The proxy client mimics
/// Firefox, but AniList's Cloudflare layer 403s browser UAs that lack
/// a full fingerprint — an app-style identifier passes through.
const ANILIST_UA: &str = "ani-gui/0.1 (https://github.com/pucci/ani-gui)";

/// Shared POST to AniList's public GraphQL endpoint. The public
/// fetchers (`trending`, the banner lookups, the id lookups) only
/// differ in query body + parser, so the request build + status
/// mapping live here once.
///
/// # Errors
/// [`AniError::Network`] on transport failure, [`AniError::RateLimited`]
/// on a 429 that is not retried or persists through the retry,
/// [`AniError::Upstream`] on any other non-2xx.
pub(crate) async fn post_graphql_public(
    client: &reqwest::Client,
    url: &str,
    body: &serde_json::Value,
    ask: crate::meta::anilist_gate::Ask,
) -> Result<bytes::Bytes> {
    // The same query sent again before the first answered — two views
    // filling the same show — waits for that answer instead of spending
    // a request of its own. Keyed by class too: a background fill the
    // gate holds back must not hand its refusal to a caller the user is
    // waiting on.
    let key = request_key(crate::meta::anilist_gate::current_class(), url, body);
    PUBLIC_IN_FLIGHT
        .run(key, || post_graphql_public_once(client, url, body, ask))
        .await
}

/// The public queries in flight, shared by identical requests.
static PUBLIC_IN_FLIGHT: std::sync::LazyLock<
    crate::meta::inflight::Inflight<Result<bytes::Bytes>>,
> = std::sync::LazyLock::new(Default::default);

/// What makes two public requests the same request: the class they
/// count as, the endpoint, and the body.
pub(crate) fn request_key(
    class: crate::meta::anilist_gate::Class,
    url: &str,
    body: &serde_json::Value,
) -> String {
    format!("{class:?}\u{0}{url}\u{0}{body}")
}

/// One public request, sent through the gate.
async fn post_graphql_public_once(
    client: &reqwest::Client,
    url: &str,
    body: &serde_json::Value,
    ask: crate::meta::anilist_gate::Ask,
) -> Result<bytes::Bytes> {
    let send = || {
        client
            .post(url)
            .header("user-agent", ANILIST_UA)
            .header("content-type", "application/json")
            .header("accept", "application/json")
            .json(body)
            .send()
    };
    // AniList rate-limits aggressively (the public API runs degraded
    // at 30 req/min) and the app's own fan-out — trending, episode
    // thumbs, airing lookups, availability seeds — can burst past it
    // right after launch. The gate owns what is done about that.
    let resp = crate::meta::anilist_gate::send(url, ask, send).await?;
    crate::meta::anilist_media::graphql_body(resp).await
}

/// Fetch the AniList trending feed, top `limit` entries.
///
/// `base_override` mirrors the convention in `scraper::hianime` —
/// `None` in prod (hits the real GraphQL endpoint), `Some(uri)` in
/// tests pointing at wiremock.
///
/// # Errors
/// - [`AniError::Network`] on connection failure.
/// - [`AniError::Upstream`] on non-2xx HTTP.
/// - [`AniError::ParseFailed`] when the response shape is wrong.
pub async fn trending(
    client: &reqwest::Client,
    limit: u8,
    base_override: Option<&str>,
) -> Result<Vec<AniListAnimeRef>> {
    let url = base_override.unwrap_or(crate::meta::anilist::stand_in::api());
    let body = serde_json::json!({
        "query": TRENDING_GQL,
        "variables": { "perPage": limit },
    });
    let bytes = post_graphql_public(client, url, &body, Ask::unkeyed(Purpose::Trending)).await?;
    parse_trending(&bytes)
}

/// Look up the AniList banner URL for a show by its MAL id.
/// Returns `None` when AniList has no media for the supplied id, or
/// when AniList has the media but no banner uploaded. Used by the
/// detail-page enrichment chain (Kitsu null cover → MAL id → here).
///
/// # Errors
/// Same as [`trending`] — Network / Upstream / ParseFailed.
pub async fn banner_for_mal_id(
    client: &reqwest::Client,
    mal_id: u32,
    base_override: Option<&str>,
) -> Result<Option<String>> {
    let url = base_override.unwrap_or(crate::meta::anilist::stand_in::api());
    let body = serde_json::json!({
        "query": BANNER_BY_MAL_GQL,
        "variables": { "idMal": mal_id },
    });
    let bytes = post_graphql_public(client, url, &body, Ask::one(Purpose::Banner)).await?;
    parse_banner_response(&bytes)
}

/// By-MAL-id query resolving AniList's numeric `mediaId`. The
/// write-back path needs it: mark-watched knows the show's MAL id
/// (via Kitsu mappings) but `SaveMediaListEntry` keys on AniList's
/// own id. Green commit fills the body in.
const MEDIA_ID_BY_MAL_GQL: &str = "query MediaIdByMal($idMal: Int!) { \
        Media(idMal: $idMal, type: ANIME) { id } \
    }";

/// Resolve a MAL id → AniList numeric `mediaId`, as the tracker bridge
/// asks it. `None` when AniList doesn't index the supplied MAL id.
/// Tests only: the query serves more than one feature, so the app asks
/// it through [`media_id_for_mal_as`], naming its purpose.
///
/// # Errors
/// Network / Upstream / ParseFailed — same as [`banner_for_mal_id`].
#[cfg(test)]
pub async fn media_id_for_mal(
    client: &reqwest::Client,
    mal_id: u32,
    base_override: Option<&str>,
) -> Result<Option<u32>> {
    media_id_for_mal_as(client, mal_id, base_override, Purpose::TrackerIds).await
}

/// Resolve a MAL id → AniList numeric `mediaId`, sent for `purpose`.
/// `None` when AniList doesn't index the supplied MAL id.
///
/// # Errors
/// Network / Upstream / ParseFailed — same as [`banner_for_mal_id`].
pub(crate) async fn media_id_for_mal_as(
    client: &reqwest::Client,
    mal_id: u32,
    base_override: Option<&str>,
    purpose: Purpose,
) -> Result<Option<u32>> {
    let url = base_override.unwrap_or(crate::meta::anilist::stand_in::api());
    let body = serde_json::json!({
        "query": MEDIA_ID_BY_MAL_GQL,
        "variables": { "idMal": mal_id },
    });
    // Shared transport: same headers as every other AniList call, plus
    // the bounded 429 retry this hand-rolled copy previously lacked.
    let bytes = post_graphql_public(client, url, &body, Ask::one(purpose)).await?;
    parse_media_id_response(&bytes)
}

/// By-AniList-id query resolving the show's MAL id — the inverse of
/// [`MEDIA_ID_BY_MAL_GQL`]. Tracker id-resolution falls back to it
/// when Kitsu carries only the `anilist/anime` mapping (fresh
/// seasonal shows): the direct mapping reaches AniList, and this
/// query bridges the rest of the way to MAL.
const MAL_ID_BY_MEDIA_GQL: &str = "query MalIdByMedia($id: Int!) { \
        Media(id: $id, type: ANIME) { idMal } \
    }";

/// Resolve an AniList numeric `mediaId` → the show's MAL id. `None`
/// when AniList has no MAL link recorded. Mirrors
/// [`media_id_for_mal_as`]'s network shape; `base_override` points at
/// wiremock in tests.
///
/// # Errors
/// Network / Upstream / ParseFailed — same as [`media_id_for_mal_as`].
pub async fn mal_id_for_media_id(
    client: &reqwest::Client,
    media_id: u32,
    base_override: Option<&str>,
) -> Result<Option<u32>> {
    let url = base_override.unwrap_or(crate::meta::anilist::stand_in::api());
    let body = serde_json::json!({
        "query": MAL_ID_BY_MEDIA_GQL,
        "variables": { "id": media_id },
    });
    let bytes = post_graphql_public(client, url, &body, Ask::one(Purpose::TrackerIds)).await?;
    parse_mal_id_response(&bytes)
}

/// Batched inverse of [`MEDIA_ID_BY_MAL_GQL`]: many MAL ids → the
/// AniList media recording them, one request per
/// [`MAL_BATCH_PAGE_SIZE`]-sized chunk, and more only for a chunk whose
/// page AniList cut. The Watch-Later bridge uses it so a rail load with
/// many Kitsu-unmapped titles costs about n/50 AniList calls instead of
/// n against the public 30 req/min limit. The episode map's lookup of
/// every media recording one MAL id ([`media_ids_recording_mal`]) asks
/// the same query for a single id.
const MEDIA_IDS_BY_MALS_GQL: &str = "query MediaIdsByMals($idMals: [Int]) { \
        Page(perPage: 50) { pageInfo { hasNextPage } \
        media(type: ANIME, idMal_in: $idMals) { id idMal } } \
    }";

/// Max MAL ids per [`media_listed_for_mals`] request — AniList's `Page`
/// caps `perPage` at 50, so larger chunks would truncate even with one
/// media per id. Several media can record one MAL id, so a full chunk
/// can still overflow; the page says so, and the chunk is split.
pub const MAL_BATCH_PAGE_SIZE: usize = super::anilist_pages::PAGE_CAP;

/// Every AniList media each of `mal_ids` is recorded by, chunked at
/// [`MAL_BATCH_PAGE_SIZE`] per request: several media can record one
/// MAL id, and the batch lists them all — a chunk whose page AniList
/// cut (`hasNextPage`) is split in two and asked again, until every
/// page is whole. Ids AniList doesn't index are absent; empty input
/// makes no request.
///
/// # Errors
/// Network / Upstream / ParseFailed — same as [`media_id_for_mal_as`].
pub async fn media_listed_for_mals(
    client: &reqwest::Client,
    mal_ids: &[u32],
    base_override: Option<&str>,
) -> Result<std::collections::HashMap<u32, Vec<u32>>> {
    use super::anilist_pages::{whole_pages, Page};
    let url = base_override.unwrap_or(crate::meta::anilist::stand_in::api());
    let pages = whole_pages(
        mal_ids,
        |chunk| async move {
            let body = serde_json::json!({
                "query": MEDIA_IDS_BY_MALS_GQL,
                "variables": { "idMals": chunk },
            });
            let ask = Ask::shows(Purpose::WatchLaterIds, chunk.len());
            let bytes = post_graphql_public(client, url, &body, ask).await?;
            if page_has_next(&bytes)? {
                return Ok(Page::Cut);
            }
            Ok(Page::Whole(parse_media_listed_by_mal_response(&bytes)?))
        },
        // More media record one MAL id than a page holds: no answer
        // the app can read whole.
        |one| Err(overflowing(&[one])),
    )
    .await?;
    Ok(pages.into_iter().flatten().collect())
}

/// Every AniList media that records `mal_id` as its MAL id, in AniList
/// id order: several can, where [`media_id_for_mal_as`] answers with one.
/// Empty when none does.
///
/// # Errors
/// Network / Upstream / ParseFailed, as [`media_id_for_mal_as`].
pub async fn media_ids_recording_mal(
    client: &reqwest::Client,
    mal_id: u32,
    base_override: Option<&str>,
) -> Result<Vec<u32>> {
    let url = base_override.unwrap_or(crate::meta::anilist::stand_in::api());
    let body = serde_json::json!({
        "query": MEDIA_IDS_BY_MALS_GQL,
        "variables": { "idMals": [mal_id] },
    });
    let bytes = post_graphql_public(client, url, &body, Ask::one(Purpose::TrackerMap)).await?;
    if page_has_next(&bytes)? {
        return Err(overflowing(&[mal_id]));
    }
    parse_media_ids_recording_mal(&bytes, mal_id)
}

/// More media record the one MAL id in `ids` than a page holds: no
/// answer the app can read whole.
fn overflowing(ids: &[u32]) -> AniError {
    AniError::ParseFailed {
        detail: format!("anilist: more media record MAL {ids:?} than a page holds"),
    }
}

#[cfg(test)]
#[path = "anilist_test.rs"]
mod tests;

#[cfg(test)]
#[path = "anilist_shared_test.rs"]
mod shared_tests;
