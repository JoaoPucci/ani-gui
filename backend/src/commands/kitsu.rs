//! Kitsu IPC commands — search + detail, transparently cached through
//! the SQLite `meta_cache` table.
//!
//! On a hit the cached body is JSON-deserialized back into our typed
//! [`KitsuAnimeRef`] and returned without any HTTP. On a miss the live
//! Kitsu client is invoked, the response is serialized back into JSON
//! and stored under the same key, and only then returned.
//!
//! Cache TTLs come from [`crate::cache::ttl`]:
//! - Search results: see [`super::kitsu_search`], which owns them.
//! - Anime detail: `ANIME_DETAIL_TTL` (7d) for a finished show, a day
//!   otherwise (`anime_detail_ttl`) — synopsis / titles / posters
//!   change rarely.
//! - Episode pages: a week once the held detail row says the show
//!   finished and has settled (`show_settled`), a day otherwise.

use crate::app::AppState;
use crate::cache::ttl::{ANIME_DETAIL_TTL, DISCOVERY_TTL, TITLE_MATCH_TTL, TRENDING_TTL};
use crate::cache::{meta_cache_get, meta_cache_put};
use crate::commands::anilist_eps_thumbs;
use crate::commands::kitsu_warm::warm_signed_image_urls;
use crate::error::{AniError, Result};
use crate::meta::kitsu::{drop_music, KitsuAnimeRef, KitsuCoverImage, KitsuEpisode};

pub use super::kitsu_search::kitsu_search;
use super::kitsu_search::SEARCH_PAGE_LIMIT;

// Schema version is encoded in the cache key prefix (`kitsu:v2:`).
// Bump when KitsuAnimeRef gains a field consumers depend on — v2 was
// the bump that added the `titles` map; v1 payloads have no titles
// map and would silently break the play flow's alt_titles fallback.
// Old un-versioned keys become misses on first access and the data
// re-fetches with the new schema.

/// Currently-airing anime ranked by user count — the home page's
/// trending list when no AniList trending list was ever kept
/// ([`kitsu_trending_anilist`]). Cache key: `kitsu:trending`,
/// TTL [`TRENDING_TTL`] (1 hour).
///
/// # Errors
/// Inherits from [`crate::meta::kitsu::KitsuClient::currently_airing_by_user_count`]
/// on cache miss.
pub async fn kitsu_trending(state: &AppState) -> Result<Vec<KitsuAnimeRef>> {
    discovery_cached(
        state,
        crate::cache::families::KITSU_TRENDING,
        TRENDING_TTL.as_secs(),
        |limit| async move { state.kitsu.currently_airing_by_user_count(limit).await },
    )
    .await
}

#[path = "kitsu_trending_anilist.rs"]
mod trending_anilist;
#[cfg(test)]
use trending_anilist::bridge_anilist_to_kitsu;
pub use trending_anilist::kitsu_trending_anilist;
#[cfg(test)]
pub(crate) use trending_anilist::kitsu_trending_anilist_with_base;

/// Top-rated anime (averageRating ≥ 70/100). Cache key:
/// `kitsu:top_rated`, TTL [`DISCOVERY_TTL`] (6 hours).
///
/// # Errors
/// Inherits from [`crate::meta::kitsu::KitsuClient::top_rated`] on miss.
pub async fn kitsu_top_rated(state: &AppState) -> Result<Vec<KitsuAnimeRef>> {
    discovery_cached(
        state,
        crate::cache::families::KITSU_TOP_RATED,
        DISCOVERY_TTL.as_secs(),
        |limit| async move { state.kitsu.top_rated(limit).await },
    )
    .await
}

/// Page size used by the discovery rows. Hard-coded so the cache key is
/// stable; if we ever expose `limit` as an arg, the cache key has to
/// include it.
const DISCOVERY_PAGE_LIMIT: u8 = 20;

/// Generic cached-fetch helper for the discovery rows.
///
/// On a hit, the cached body is JSON-deserialized back into the typed list.
/// On a miss, the supplied async fetcher runs, the result is cached, and
/// returned. Errors aren't cached (next call retries).
async fn discovery_cached<F, Fut>(
    state: &AppState,
    cache_key: &str,
    ttl_seconds: u64,
    fetch: F,
) -> Result<Vec<KitsuAnimeRef>>
where
    F: FnOnce(u8) -> Fut,
    Fut: std::future::Future<Output = Result<Vec<KitsuAnimeRef>>>,
{
    if let Some(body) = meta_cache_get(&state.cache_pool, cache_key)? {
        if let Ok(hits) = serde_json::from_str::<Vec<KitsuAnimeRef>>(&body) {
            warm_signed_image_urls(state, &body);
            return Ok(drop_music(hits));
        }
    }
    let hits = fetch(DISCOVERY_PAGE_LIMIT).await?;
    if let Ok(body) = serde_json::to_string(&hits) {
        let _ = meta_cache_put(&state.cache_pool, cache_key, &body, ttl_seconds);
        warm_signed_image_urls(state, &body);
    }
    Ok(hits)
}

/// Kitsu's episodes endpoint caps `page[limit]` at 20 (`code: 118 —
/// "Limit exceeds maximum page size of 20"` if you push higher), unlike
/// the anime search endpoint which allows 24. Hard-coded ceiling here.
pub(crate) const EPISODES_PAGE_LIMIT: u8 = 20;

/// Fetch a page of episodes for an anime. `page` is 1-based and
/// translates to a Kitsu `page[offset]` of `(page-1)*limit`. Each page
/// caches independently under `kitsu:episodes:<id>:p<n>`, for the
/// lifetime the show's detail row held when the page is written earns
/// it ([`super::show_settled::held_settled`]): a week for a finished
/// show that has settled, a day otherwise, an airing show gaining an
/// episode a week. Neither the Continue card's title-search match nor
/// the detail page orders the detail read ahead of the episodes, so a
/// page written with no detail held is kept the day.
///
/// # Errors
/// Inherits from [`crate::meta::kitsu::KitsuClient::episodes`] on miss.
pub async fn kitsu_episodes(
    state: &AppState,
    anime_id: &str,
    page: u32,
) -> Result<Vec<KitsuEpisode>> {
    kitsu_episodes_with(state, anime_id, page, false).await
}

/// [`kitsu_episodes`] past the cached page: a user asked whether an
/// episode the page leaves undated has aired since. The fetched page
/// replaces the cached one.
///
/// # Errors
/// As [`kitsu_episodes`].
pub async fn kitsu_episodes_refresh(
    state: &AppState,
    anime_id: &str,
    page: u32,
) -> Result<Vec<KitsuEpisode>> {
    kitsu_episodes_with(state, anime_id, page, true).await
}

/// [`kitsu_episodes`] or [`kitsu_episodes_refresh`], as the route's
/// flag says.
///
/// # Errors
/// As [`kitsu_episodes`].
pub async fn kitsu_episodes_with(
    state: &AppState,
    anime_id: &str,
    page: u32,
    refresh: bool,
) -> Result<Vec<KitsuEpisode>> {
    let p = page.max(1);
    let key = format!("{}{anime_id}:p{p}", crate::cache::families::KITSU_EPISODES);
    let cached = if refresh {
        None
    } else {
        meta_cache_get(&state.cache_pool, &key)?
    };
    let eps = if let Some(body) = cached {
        if let Ok(eps) = serde_json::from_str::<Vec<KitsuEpisode>>(&body) {
            warm_signed_image_urls(state, &body);
            eps
        } else {
            kitsu_episodes_fresh(state, anime_id, p, &key).await?
        }
    } else {
        kitsu_episodes_fresh(state, anime_id, p, &key).await?
    };
    // Skip the AniList lookup entirely when every row Kitsu returned
    // already has a thumbnail — the merge would be a no-op and the
    // round-trip would only burn a cold-cache `/mappings` call + an
    // AniList rate-limit slot.
    if !anilist_eps_thumbs::needs_backfill(&eps) {
        return Ok(eps);
    }
    // Cap the cold-cache cost of the enrichment chain (Kitsu mappings
    // + AniList GraphQL) at a tight budget. proxy_http's own timeout
    // is 120s — long enough that a slow upstream would stall
    // /api/kitsu/episodes when the route should just degrade to
    // Kitsu-only data. On timeout, return the Kitsu page directly.
    let anilist = match tokio::time::timeout(
        ANILIST_ENRICHMENT_BUDGET,
        anilist_eps_thumbs::thumbs_for_show(state, anime_id),
    )
    .await
    {
        Ok(m) => m,
        Err(_) => {
            tracing::warn!(
                anime_id,
                "anilist enrichment exceeded budget; returning Kitsu-only",
            );
            return Ok(eps);
        }
    };
    Ok(anilist_eps_thumbs::merge_thumbs_on(eps, p, &anilist))
}

/// Wall-clock budget the `/api/kitsu/episodes` route gives the AniList
/// enrichment chain (Kitsu /mappings round-trip + AniList GraphQL,
/// asked again by AniList id when AniList lacks the MAL id + cache
/// write). Tight on purpose — the underlying `proxy_http` has a
/// 120s timeout, which would stall the route when the user just wants
/// the Kitsu data we already loaded. On budget exhaustion the route
/// degrades to a Kitsu-only response.
const ANILIST_ENRICHMENT_BUDGET: std::time::Duration = std::time::Duration::from_secs(2);

/// One page of an anime's episodes as Kitsu lists them: the row
/// [`kitsu_episodes`] caches, or Kitsu's answer when it holds none,
/// cached the same way. No thumbnail backfill — the reader wants
/// Kitsu's own rows.
///
/// # Errors
/// As [`kitsu_episodes`].
pub(crate) async fn kitsu_episode_page(
    state: &AppState,
    anime_id: &str,
    page: u32,
) -> Result<Vec<KitsuEpisode>> {
    Ok(kitsu_episode_page_served(state, anime_id, page).await?.0)
}

/// [`kitsu_episode_page`], with how many rows Kitsu served on the
/// page when this read is the one that asked Kitsu for it. `None`
/// when the kept page answered: it holds the rows the parser kept,
/// and nothing of how many there were.
///
/// # Errors
/// As [`kitsu_episodes`].
pub(crate) async fn kitsu_episode_page_served(
    state: &AppState,
    anime_id: &str,
    page: u32,
) -> Result<(Vec<KitsuEpisode>, Option<usize>)> {
    let p = page.max(1);
    let key = format!("{}{anime_id}:p{p}", crate::cache::families::KITSU_EPISODES);
    if let Some(body) = meta_cache_get(&state.cache_pool, &key)? {
        if let Ok(eps) = serde_json::from_str::<Vec<KitsuEpisode>>(&body) {
            return Ok((eps, None));
        }
    }
    let fetched = episodes_page_fresh(state, anime_id, p, &key).await?;
    Ok((fetched.episodes, Some(fetched.served)))
}

/// The entries Kitsu relates an anime to
/// ([`crate::meta::kitsu::KitsuClient::media_relationships`]), cached
/// under `kitsu:relations:v3:<id>` for as long as a finished show's
/// detail row.
///
/// v2: the parser refuses a page naming a destination it does not
/// include. A v1 row may hold such an entry, read then as one of no
/// format or status.
///
/// v3: each relation carries the day its destination started, which
/// orders Kitsu's parts, and a destination that leaves out its subtype,
/// status, count or start is no answer. A v2 row carries no start, read
/// then as parts whose order the dates do not settle, and may come from
/// the looser reader before that.
///
/// # Errors
/// As the client's, on a miss.
pub async fn kitsu_relationships(
    state: &AppState,
    anime_id: &str,
) -> Result<crate::meta::kitsu::KitsuRelations> {
    let key = format!("{}{anime_id}", crate::cache::families::KITSU_RELATIONS);
    if let Some(body) = meta_cache_get(&state.cache_pool, &key)? {
        if let Ok(rel) = serde_json::from_str(&body) {
            return Ok(rel);
        }
    }
    let rel = state.kitsu.media_relationships(anime_id).await?;
    if let Ok(body) = serde_json::to_string(&rel) {
        let _ = meta_cache_put(&state.cache_pool, &key, &body, ANIME_DETAIL_TTL.as_secs());
    }
    Ok(rel)
}

async fn kitsu_episodes_fresh(
    state: &AppState,
    anime_id: &str,
    page: u32,
    key: &str,
) -> Result<Vec<KitsuEpisode>> {
    Ok(episodes_page_fresh(state, anime_id, page, key)
        .await?
        .episodes)
}

/// Whether a page of Kitsu's episodes kept moves the count of what the
/// steps route reads ([`crate::sources::kept_revision`]): only with the
/// video sources on, the one mode whose steps read Kitsu's lengths.
pub(crate) async fn page_moves_facts(state: &AppState) -> bool {
    matches!(
        crate::offer::mode::of(state).await,
        crate::offer::Mode::Sources(_)
    )
}

/// [`page_moves_facts`], without waiting for the launch's flags: a page
/// kept while they are still being decided moves the count whatever the
/// mode turns out to be. Waiting would hold the page up to three seconds
/// ([`crate::flags::store::SETTLE_LIMIT`]) past its fetch; a count moved
/// for nothing costs the renderer a re-read of its steps answers. The
/// window opens once the flags are decided (electron/lib/launch-flags.cjs),
/// so a renderer's read meets undecided flags only when the window opened
/// without them.
async fn page_moves_facts_now(state: &AppState) -> bool {
    !state.flags.is_settled() || page_moves_facts(state).await
}

/// Ask Kitsu for a page of episodes and keep its episodes under
/// `key`. What is kept is the episodes alone, as it always was.
async fn episodes_page_fresh(
    state: &AppState,
    anime_id: &str,
    page: u32,
    key: &str,
) -> Result<crate::meta::kitsu::EpisodesPage> {
    let fetched = state
        .kitsu
        .episodes_page(anime_id, page, EPISODES_PAGE_LIMIT)
        .await?;
    if let Ok(body) = serde_json::to_string(&fetched.episodes) {
        let settled = super::show_settled::held_settled(&state.cache_pool, anime_id);
        let ttl = crate::cache::ttl::show_row_ttl(settled).as_secs();
        // The steps route reads Kitsu's lengths from the pages kept:
        // counted once written ([`page_moves_facts_now`]).
        if meta_cache_put(&state.cache_pool, key, &body, ttl).is_ok()
            && page_moves_facts_now(state).await
        {
            crate::sources::kept_revision::moved();
        }
        warm_signed_image_urls(state, &body);
    }
    Ok(fetched)
}

/// Look up an anime by its slug — Kitsu's URL-stable identifier.
/// Used as a fallback when the text search doesn't include a sequel
/// (Kitsu's `filter[text]` ranks the most-popular sibling and drops
/// alternates entirely for some titles, e.g. JoJo Stone Ocean Part 2).
///
/// Cached under `kitsu:anime-slug:<slug>` with [`ANIME_DETAIL_TTL`].
///
/// # Errors
/// Inherits from [`crate::meta::kitsu::KitsuClient::anime_by_slug`].
pub async fn kitsu_anime_by_slug(state: &AppState, slug: &str) -> Result<Option<KitsuAnimeRef>> {
    let key = format!("{}{slug}", crate::cache::families::KITSU_ANIME_SLUG);
    if let Some(body) = meta_cache_get(&state.cache_pool, &key)? {
        if let Ok(detail) = serde_json::from_str::<Option<KitsuAnimeRef>>(&body) {
            warm_signed_image_urls(state, &body);
            return Ok(detail);
        }
    }
    let detail = state.kitsu.anime_by_slug(slug).await?;
    if let Ok(body) = serde_json::to_string(&detail) {
        let _ = meta_cache_put(&state.cache_pool, &key, &body, ANIME_DETAIL_TTL.as_secs());
        warm_signed_image_urls(state, &body);
    }
    Ok(detail)
}

/// Title-match cache: maps `(provider, provider title, cour) → kitsu_id`. Stored
/// in the shared `meta_cache` table under a `title-match:` key prefix
/// so the home page's Continue Watching strip skips a kitsuSearch +
/// pickKitsuMatch round-trip on subsequent loads.
///
/// Title is normalized (trim + lowercase) so cosmetic whitespace /
/// case differences hash to the same row. TTL is [`TITLE_MATCH_TTL`]
/// (30 days) — the title→id mapping rarely changes and re-resolving
/// is cheap when it does (just a stale-id detection on the detail
/// fetch, then re-search).
/// Cache key version. Bumped when the resolution rules change in a
/// way that previous mappings would now be wrong:
///
/// - v1: original picker (first hit). Wrote bad mappings for all
///   multi-cour entries since the picker collapsed siblings.
/// - v2: slug-fetch fallback for cour > 1 (commit 86e02d2). Old v1
///   mappings now orphaned, replaced by fresh v2 lookups.
/// - v3: the key carries the provider whose title it maps, so two
///   providers naming different shows identically cannot read or
///   overwrite each other's mapping. v2 rows are orphaned rather
///   than left answering for another provider.
/// - v4: the pick takes the hit from the row's year, then the hit
///   titled as the row, before the hit whose slug the title spells. A
///   v3 row can hold a pick this one would not make — Black Clover's
///   one-episode special for the TV series, the 2012 JoJo for the
///   2000 OVA — so v3 rows are not read and the next load picks again;
///   the launch's cache reclaim deletes them (`crate::cache::families`).
/// - v5: the title guess searches Kitsu without the dashes no ASCII
///   letter or digit leads, which Kitsu read as exclusions, and the
///   reverse resolve it falls back to reads words a show key runs
///   together as the entry's. A v4 row can hold a pick either rule made
///   wrong — a pick among the hits Kitsu returned for Re:ZERO without
///   "Starting", or Season 2 Part 2 for Re:ZERO Season 2; re-keying
///   lets the next load re-derive it.
/// - v6: the guess no longer offers the picker a hit the row rules out
///   by the episode it reached or its title
///   ([`crate::commands::continue_guess`]). A v5 row can hold one of
///   those — the New Year's Special for "Jujutsu Kaisen (TV)", Fuyu no
///   Suta-furu-tsu for hianime's "My Star" — so v5 rows are not read
///   and the next load picks again.
/// - v7: when the row refutes every hit its title search returns — a
///   movie the title names that the hit is not, a recap neither its
///   title nor its show key names, a later season its key names — the
///   guess withholds them all and goes on to the show key's words
///   ([`crate::commands::continue_guess::refutes`]). A v6 row can hold
///   one of those — One Piece Movie 1 for "One Piece: The Movie 14 -
///   Stampede" — and a v6 match is checked alone, which the refuting
///   rules do not judge, so v6 rows are not read.
pub(crate) const TITLE_MATCH_VERSION: u32 = 7;

/// The first version whose keys name the provider segment
/// ([`title_match_prefix`]); the versions before it keyed the title
/// alone.
pub(crate) const FIRST_SEGMENTED_TITLE_MATCH_VERSION: u32 = 3;

/// The first version that keys a row's title match by the year the row
/// names ([`crate::commands::title_match_year`]).
pub(crate) const FIRST_YEAR_KEYED_TITLE_MATCH_VERSION: u32 = 4;

/// The key a title match for `title`'s `cour` is stored under.
pub(crate) fn title_match_key(
    provider: Option<crate::scraper::provider::ProviderId>,
    title: &str,
    cour: u32,
) -> String {
    format!("{}{cour}", title_match_prefix(provider, title))
}

/// The key every cour of `title`'s title-match rows starts with. The
/// segment after the version names the provider whose title it is:
/// its label, or [`LEGACY_TITLE_MATCH_SEGMENT`] for a history row whose
/// key names no provider.
pub(crate) fn title_match_prefix(
    provider: Option<crate::scraper::provider::ProviderId>,
    title: &str,
) -> String {
    title_match_prefix_at(TITLE_MATCH_VERSION, provider, title)
}

/// [`title_match_prefix`] as `version` wrote it — a version from
/// [`FIRST_SEGMENTED_TITLE_MATCH_VERSION`] on.
pub(crate) fn title_match_prefix_at(
    version: u32,
    provider: Option<crate::scraper::provider::ProviderId>,
    title: &str,
) -> String {
    let normalized = title.trim().to_lowercase();
    let segment = provider.map_or(LEGACY_TITLE_MATCH_SEGMENT, |p| p.label());
    format!(
        "{}{segment}:{normalized}:c",
        crate::cache::families::title_match_at(version)
    )
}

/// The provider segment of a title match for a history row whose key
/// names no provider — a row from a provider the app no longer ships.
pub(crate) const LEGACY_TITLE_MATCH_SEGMENT: &str = "legacy";

/// The segments a bare history row's title matches were written under
/// before bare keys named no provider: anidb.app's label, while the
/// app shipped it. Nothing files a match under them now, and every
/// match under them is a v3 key, which no family declares since v4: the
/// launch's cache reclaim deletes them ([`crate::cache::families`])
/// before anything reads. A removal of the row still asks for them, as
/// does the launch sweep ([`crate::retired_provider`]), and finds them
/// only where a reclaim was refused.
pub(crate) const RETIRED_TITLE_MATCH_SEGMENTS: &[&str] = &["anidb.app"];

/// Read the cached `(title, cour) → kitsu_id` mapping. Returns `None`
/// on miss; errors propagate the SQLite read failure.
pub fn title_match_get(
    state: &AppState,
    provider: Option<crate::scraper::provider::ProviderId>,
    title: &str,
    cour: u32,
) -> Result<Option<String>> {
    meta_cache_get(&state.cache_pool, &title_match_key(provider, title, cour))
}

/// Persist a `(title, cour) → kitsu_id` mapping under TITLE_MATCH_TTL.
/// Idempotent — re-puts overwrite the prior value, which is the
/// behaviour the picker wants when Kitsu re-catalogues an entry.
pub fn title_match_put(
    state: &AppState,
    provider: Option<crate::scraper::provider::ProviderId>,
    title: &str,
    cour: u32,
    kitsu_id: &str,
) -> Result<()> {
    meta_cache_put(
        &state.cache_pool,
        &title_match_key(provider, title, cour),
        kitsu_id,
        TITLE_MATCH_TTL.as_secs(),
    )
}

/// Cache key for the reverse `provider show_id → kitsu_id` mapping.
/// Recorded on every successful play (where we know both ids) so
/// the home-page Continue Watching strip can look up the right
/// Kitsu entry by show_id instead of fuzzy-text-searching the
/// possibly-typo'd provider title.
///
/// Schema versions:
/// - v1: original — populated whenever `resolve_allmanga_show_id`
///   landed on a Kitsu candidate. The resolver leans on the same
///   alias-walk + title-match path as the picker, so its output
///   tracked every picker-rule change without the cache key being
///   aware of it. v1 rows stamped under the old multi-cour picker /
///   pre-year-tie-break / pre-`type`/`status`/`episodeCount`
///   disambiguation logic could resolve to the wrong Kitsu entry —
///   visible on the home page as duplicated Continue Watching cards
///   pointing at sibling shows.
/// - v2: cosmetic version bump to invalidate every existing row on
///   first launch after upgrade. The picker logic at the read site
///   re-resolves on miss and writes a fresh row under v2, so all
///   pre-fix mappings are replaced inside one cache TTL of normal
///   use (or immediately the first time the user opens a card).
/// - v3: show ids moved to anidb slugs and the picker was reworked
///   live against the new provider, gaining the subtype disproof
///   along the way. A v2 row stamped by one of those early builds
///   binds the wrong slug to a Kitsu entry — a movie's slug to a
///   non-movie entry, or one show's id to a sibling's slug — and
///   every surface that resolves a history row trusts the mapping,
///   so one bad row keeps steering a show to the wrong page for its
///   whole TTL. Re-keying orphans them; the next successful resolve
///   stamps a fresh v3 row.
/// - v4: the entry's titles rule the pick. A v3 row can bind a
///   sibling's key to the entry the user asked for — Gintama's
///   "Second Half War" to Shirogane no Tamashii-hen — where the
///   sibling's title carries no cour marker the guard could refuse
///   it on; re-keying lets the next resolve re-derive it.
/// - v5: names vouch for a countless or single-video pick. A v4 row
///   can bind another show's key to the entry the user asked for —
///   Dragon Ball Super's to Dragon Ball Super: Ginga Patrol, picked
///   for an entry with no count or year — where the title carries no
///   cour marker the guard could refuse it on; re-keying lets the
///   next resolve re-derive it.
/// - v6: a countless entry with a year takes only a hit its year or
///   its name vouches for, and the probe head's evidence reaches as
///   far as its five. A v5 row can bind the series' key to a
///   subtitled sequel the provider does not list, taken without a
///   count on a year the filter only tolerated, or a spinoff's key to
///   an entry whose broad listing went uncut — where the title
///   carries no cour marker the guard could refuse it on; re-keying
///   lets the next resolve re-derive it.
/// - v7: an entry with a count and no year takes only a hit the title
///   searched or one of its own names vouches for. A v6 row can bind
///   another show's key to such an entry — Girlfriend, Girlfriend's to
///   Mo Du Zhe, whose count it merely fit — where the title carries no
///   cour marker the guard could refuse it on; re-keying lets the next
///   resolve re-derive it.
/// - v8: a dated entry with a count takes only a hit a name vouches
///   for, and a dated entry's hit its own page files under Hentai is
///   never a pick. A v7 row can bind a same-year show's key to such an
///   entry — Medaka Box Abnormal's to HenSemi (TV) — where the title
///   carries no cour marker the guard could refuse it on; re-keying
///   lets the next resolve re-derive it.
/// - v9: an undated entry's pick reads the entry page of each listing
///   it would serve and never takes one filed under Hentai or rated
///   Rx, nor one whose page lists no genre and no ordinary rating. A v8
///   row can bind a hentai's key to an
///   undated entry one of whose names it is listed under; re-keying
///   lets the next resolve re-derive it.
/// - v10: words a show key runs together name the entry whose titles
///   keep them apart ("rezero" is "Re:ZERO"). A v9 row can bind a
///   season's key to a later part of it — Re:ZERO Season 2's to Season
///   2 Part 2, taken on its slug's cour after the resolve passed over
///   Season 2 — or to nothing it could name at all; re-keying lets the
///   next resolve re-derive it.
/// - v11: a number of up to three digits before a Japanese counter
///   ("Show 100期") and a marker's number glued to the Japanese after
///   it are read as ordinals, and a kanji number glued to a digit is
///   no number. A v10 row can bind another show's key to such an entry
///   — "Show 28号"'s to "Show 2八号", which the picker now refuses —
///   where the title carries no cour marker the guard could refuse it
///   on; re-keying lets the next resolve re-derive it.
///
/// A change to the picker's recorded answers moves this, with the
/// availability verdicts' version, the play schema and the listing
/// source's memory's version (`tests/arch/picker_cache_stamp.sh`).
pub(crate) const ALLMANGA_KITSU_VERSION: u32 = 11;

pub(crate) fn allmanga_kitsu_key(show_id: &str) -> String {
    format!("{}{show_id}", crate::cache::families::mapping())
}

/// The mark a play leaves beside the mapping it stored, naming the
/// Kitsu id it stored ([`crate::commands::kitsu_played`]). Under the
/// mapping's prefix, so clearing the history takes it with them.
pub(crate) fn allmanga_kitsu_played_key(show_id: &str) -> String {
    format!("{}{show_id}", crate::cache::families::MAPPING_PLAYED)
}

/// Read the cached `provider show_id → kitsu_id` mapping. Returns
/// `None` on miss; SQLite errors propagate.
pub fn allmanga_kitsu_get(state: &AppState, show_id: &str) -> Result<Option<String>> {
    meta_cache_get(&state.cache_pool, &allmanga_kitsu_key(show_id))
}

/// Persist an `provider show_id → kitsu_id` mapping. Same TTL as
/// `title_match` (30d) — the mapping is as stable as Kitsu's id
/// space, and re-puts on every successful play keep it fresh.
///
/// A write that is not a play's takes the play's mark first, so a
/// mapping it replaces cannot lend the mark to it.
pub fn allmanga_kitsu_put(state: &AppState, show_id: &str, kitsu_id: &str) -> Result<()> {
    crate::cache::meta_cache_delete(&state.cache_pool, &allmanga_kitsu_played_key(show_id))?;
    meta_cache_put(
        &state.cache_pool,
        &allmanga_kitsu_key(show_id),
        kitsu_id,
        TITLE_MATCH_TTL.as_secs(),
    )
}

/// Persist the mapping a play stored: the show the user played, as
/// against one a resolve guessed ([`crate::commands::kitsu_played`]).
///
/// # Errors
/// SQLite write failures propagate.
/// The mapping goes first and the mark after it: a mark that fails to
/// save leaves the mapping read as a guess, never a guess read as
/// played.
pub fn allmanga_kitsu_put_played(state: &AppState, show_id: &str, kitsu_id: &str) -> Result<()> {
    allmanga_kitsu_put(state, show_id, kitsu_id)?;
    meta_cache_put(
        &state.cache_pool,
        &allmanga_kitsu_played_key(show_id),
        kitsu_id,
        TITLE_MATCH_TTL.as_secs(),
    )
}

/// Evict a single `provider show_id → kitsu_id` mapping. Used by the
/// frontend's `resolveKitsuMatch` step 0 to drop a binding to a music
/// entry, the one binding provably wrong: no play starts from a music
/// entry and no resolve picks one now, so such a binding is never a
/// show the app played — the original Idol bug left them, guessed by
/// a version before the music filter. A binding it merely doubts is
/// passed over and kept. SQLite errors propagate; a missing row is not
/// an error (DELETE on no rows is a no-op).
pub fn allmanga_kitsu_delete(state: &AppState, show_id: &str) -> Result<()> {
    crate::cache::meta_cache_delete(&state.cache_pool, &allmanga_kitsu_played_key(show_id))?;
    crate::cache::meta_cache_delete(&state.cache_pool, &allmanga_kitsu_key(show_id))
}

/// Evict the show's mapping while it is still `kitsu_id`, the id the
/// caller judged. The caller read the mapping and then waited on Kitsu,
/// and a play can store another one meanwhile; that mapping, and the
/// mark beside it, are not the one judged and stay. Held against the
/// history, as a play's write is, so the check and the delete see the
/// same mapping. SQLite errors propagate.
pub fn allmanga_kitsu_delete_named(state: &AppState, show_id: &str, kitsu_id: &str) -> Result<()> {
    crate::history::guard::hold(&state.history_path, |_| {
        delete_while_named(state, show_id, kitsu_id).map(drop)
    })
}

/// Evict the show's mapping if it is still `kitsu_id`, returning
/// whether it was. The caller holds the history, so the check and the
/// delete see the same mapping.
fn delete_while_named(state: &AppState, show_id: &str, kitsu_id: &str) -> Result<bool> {
    // Both sides as their digits: the renderer names what the mapping
    // read handed it, and the cour guard names the value as stored.
    let stored = allmanga_kitsu_get(state, show_id)?;
    if !stored
        .as_deref()
        .is_some_and(|stored| crate::history::same_kitsu_id(stored, kitsu_id))
    {
        return Ok(false);
    }
    allmanga_kitsu_delete(state, show_id).map(|()| true)
}

/// Persist the reverse mapping with a cross-cour integrity guard.
/// Compares the cour suffix on `show_title` against the cour suffix
/// on the Kitsu detail's slug; on disagreement the write is skipped
/// and a warning is logged. Fetch failures yield no signal and let
/// the write proceed (the comment on the call site at
/// `api::post_play_mark_watched` describes the full rationale).
///
/// A refused write also turns the same evidence on the mapping the
/// key already has, and drops it when the title's cour disagrees
/// with that entry's slug too. The caller has just recorded the
/// watch and advanced the key's stamp, and the newest stamp decides
/// which of a show's rows resumes; a stale mapping left standing
/// would put this row in front of one that maps correctly, and the
/// detail page would resume the wrong episode. Dropping it costs one
/// deterministic shortcut: the next reverse resolve re-derives the
/// mapping from the slug.
///
/// Returns whether the guard accepted the pairing, so the caller can
/// settle the history row's id on the same verdict rather than asking
/// the guard again.
///
/// `begun` is the moment the caller's recording began. The guard waits
/// on Kitsu, and the row can change meanwhile; a show removed since
/// `begun` is not mapped again, the removal having taken the mapping
/// with the row, and a row a later watch wrote since keeps the mapping
/// that watch stores ([`crate::history::guard`]).
pub async fn try_put_allmanga_kitsu_mapping(
    state: &AppState,
    show_id: &str,
    show_title: &str,
    kitsu_id: &str,
    begun: crate::history::guard::Epoch,
) -> bool {
    // Every provider's ids are guarded. The resolve carries no
    // identity the guard could defer to — no Kitsu or MyAnimeList
    // id, only the title, year and count the picker scored — so a
    // wrongly picked sibling cour on any provider would otherwise
    // persist the caller's Kitsu id under its slug, the row Continue
    // Watching and resume then read. Lifting the guard for a provider
    // wants identity provenance the resolve does not carry yet.
    if cour_pairing_disagrees(state, show_title, kitsu_id).await {
        tracing::warn!(
            show_id = %show_id,
            kitsu_id = %kitsu_id,
            show_title = %show_title,
            "play: provider→kitsu mapping rejected (cross-cour mismatch)",
        );
        drop_mapping_the_title_disagrees_with(state, show_id, show_title, begun, |_| {}).await;
        return false;
    }
    let stored = crate::history::guard::hold(&state.history_path, |held| {
        if held.show_changed_since(begun, show_id) {
            return Ok(());
        }
        allmanga_kitsu_put_played(state, show_id, kitsu_id)
    });
    if let Err(e) = stored {
        tracing::warn!(
            show_id = %show_id,
            kitsu_id = %kitsu_id,
            error = ?e,
            "play: provider→kitsu mapping write failed",
        );
    }
    true
}

/// Drop the key's stored mapping when the title's cour disagrees
/// with the stored entry's slug — the check that just refused a
/// write, applied to the row it would have replaced. A row stamped
/// before the guard existed can be the poison it was written
/// against: the refused entry itself, or another sibling cour. A
/// mapping the evidence does not condemn stays, and so does one
/// whose entry cannot be fetched, since silence is not disagreement,
/// and so does one a row changed since `begun` is read through: a
/// later watch stored it, past its own guard. Nor does a mapping
/// stored while the judged one was being judged go: a resolve's guess
/// moves no watch, so only comparing the mapping finds it.
///
/// `judged` runs once the stored mapping is condemned and before the
/// drop — the point a test stores another mapping at.
async fn drop_mapping_the_title_disagrees_with(
    state: &AppState,
    show_id: &str,
    show_title: &str,
    begun: crate::history::guard::Epoch,
    judged: impl FnOnce(&AppState),
) {
    let stored = match allmanga_kitsu_get(state, show_id) {
        Ok(Some(stored)) => stored,
        Ok(None) => return,
        Err(e) => {
            tracing::warn!(
                show_id = %show_id,
                error = ?e,
                "play: provider→kitsu mapping read failed",
            );
            return;
        }
    };
    if !cour_pairing_disagrees(state, show_title, &stored).await {
        return;
    }
    judged(state);
    let dropped = crate::history::guard::hold(&state.history_path, |held| {
        if held.show_changed_since(begun, show_id) {
            return Ok(false);
        }
        delete_while_named(state, show_id, &stored)
    });
    match dropped {
        Ok(false) => {}
        Ok(true) => tracing::warn!(
            show_id = %show_id,
            kitsu_id = %stored,
            show_title = %show_title,
            "play: stale provider→kitsu mapping dropped (cross-cour mismatch)",
        ),
        Err(e) => tracing::warn!(
            show_id = %show_id,
            kitsu_id = %stored,
            error = ?e,
            "play: stale provider→kitsu mapping delete failed",
        ),
    }
}

/// True when both sides carry positive cour evidence AND it
/// disagrees. Missing evidence (Kitsu fetch failure; a provider
/// `show_title` without a Part/Cour/Season suffix; a Kitsu detail
/// with `slug = None` entirely) returns false — step 0's frontend
/// cour check passes over a genuinely cross-cour row on every read,
/// and persisting is preferable to forfeiting the deterministic
/// shortcut every sequel reload.
///
/// Note the slug treatment: Kitsu's slug convention encodes Part 1
/// as no suffix (`jojo-..-stone-ocean`) and Parts ≥ 2 as a
/// `-part-N` suffix. So a slug that's present but has no suffix is
/// POSITIVE evidence (cour 1), not missing evidence — that's the
/// signal that catches the original Stone Ocean Part 2 → Part 1
/// poison. Only an absent `slug` field counts as no evidence. A slug
/// can mark a later season without a suffix (`gintama-2`), so an
/// entry whose own titles include `show_title` agrees whatever its
/// slug says ([`crate::commands::cour_pairing::entry_disagrees`]).
pub(crate) async fn cour_pairing_disagrees(
    state: &AppState,
    show_title: &str,
    kitsu_id: &str,
) -> bool {
    use crate::commands::cour::cour_from_title;
    // Without cour evidence on the provider's side there is nothing
    // to disagree with, so Kitsu is not asked at all.
    let Some(provider_cour) = cour_from_title(show_title) else {
        return false;
    };
    let Ok(detail) = kitsu_anime_detail(state, kitsu_id).await else {
        return false;
    };
    crate::commands::cour_pairing::entry_disagrees(show_title, provider_cour, &detail)
}

/// [`cour_pairing_disagrees`] answered from the cache alone: `None`
/// when the title carries cour evidence and the cache holds no detail
/// for `kitsu_id`, so only a Kitsu read could judge the pairing.
pub(crate) fn cached_cour_pairing_verdict(
    state: &AppState,
    show_title: &str,
    kitsu_id: &str,
) -> Option<bool> {
    let Some(provider_cour) = crate::commands::cour::cour_from_title(show_title) else {
        return Some(false);
    };
    let body = meta_cache_get(&state.cache_pool, &anime_detail_key(kitsu_id)).ok()??;
    let detail: KitsuAnimeRef = serde_json::from_str(&body).ok()?;
    Some(crate::commands::cour_pairing::entry_disagrees(
        show_title,
        provider_cour,
        &detail,
    ))
}

/// Whether a Kitsu `subtype` is a music video. The reverse resolve's
/// Kitsu search skips them, as every search the app offers does
/// ([`crate::meta::kitsu::drop_music`]: Kitsu lists far more music
/// videos than the provider serves) — otherwise a search term like
/// "Idol" resolves to the YOASOBI MV and persists its id into the
/// reverse mapping.
/// Case-insensitive; an absent subtype is not music.
fn is_music_subtype(subtype: Option<&str>) -> bool {
    subtype
        .map(|s| s.eq_ignore_ascii_case("music"))
        .unwrap_or(false)
}

/// Bridge a history-recorded show_id to its Kitsu entry. Slug-shaped
/// rows — a provider's, or anidb.app's bare ones — resolve by
/// searching Kitsu with the slug's own words; a match
/// persists the `(show_id → kitsu_id)` reverse mapping so subsequent
/// calls short-circuit through `allmanga_kitsu_get`, unless a play
/// stored the mapping there or no history row carries the show id any
/// more ([`crate::commands::kitsu_played::store_guess`]). Legacy allanime
/// rows resolve only through an already-stamped mapping — their alias
/// source (allanime's `Show` endpoint) retired with the provider.
///
/// Returns `Ok(None)` when:
///   - The reverse cache has no entry AND
///   - the id isn't slug-shaped (legacy allanime row) OR
///   - the slug-derived Kitsu search returned zero usable hits.
///
/// Returns `Ok(Some(_))` on:
///   - Reverse-cache hit (fast path, no HTTP).
///   - Successful slug-derived Kitsu match.
///
/// # Errors
/// Cache I/O errors propagate; HTTP failures fall through to
/// `Ok(None)` so the caller (Continue Watching) can still render
/// the bare history title without breaking.
pub async fn resolve_allmanga_show_id(
    state: &AppState,
    show_id: &str,
    bypass_cache: bool,
) -> Result<Option<KitsuAnimeRef>> {
    // 1) Reverse-cache fast path. If we've resolved this show before
    //    (or a successful play stamped the mapping), the kitsu_id is
    //    one cached IPC away. anime_detail itself is cached too, so
    //    a warm lookup is two synchronous SQLite reads.
    //
    //    Skipped when `bypass_cache` — the resolver (Continue Watching)
    //    only reaches enrichment after it has already read AND rejected
    //    this reverse row (count/music/title guard). Re-reading it here
    //    would hand back the very id it just rejected, so the caller asks
    //    us to go straight to re-resolution instead.
    if !bypass_cache {
        if let Ok(Some(kid)) = allmanga_kitsu_get(state, show_id) {
            if let Ok(detail) = kitsu_anime_detail(state, &kid).await {
                return Ok(Some(detail));
            }
            // Stale id (Kitsu removed it, or the cached row is bad), or
            // a gone mark the read could not take — fall through and
            // re-resolve.
        }
    }

    // 2) Slug-shaped rows carry their identity in the slug itself —
    //    the hyphenated words are the show's title, whichever provider
    //    the key names. Search Kitsu with them directly; a miss stays
    //    a soft None.
    let key = crate::scraper::provider::ShowKey::parse(show_id);
    if let Some(term) = key.search_term() {
        // The cour is read off the slug's words — the slug less the
        // provider's numeric tail, which would otherwise read as a
        // trailing number — since a slug's cour forms include a bare
        // number before the keyword that the term's words do not
        // carry.
        let cour = crate::scraper::provider::slug_words(&key.slug)
            .and_then(crate::commands::cour::cour_from_slug);
        return Ok(first_kitsu_match(state, show_id, cour, std::iter::once(term)).await);
    }

    // 3) Anything else is a legacy allanime row. Its only alias
    //    source was allanime's Show endpoint, gone with the provider
    //    — without a stamped mapping the row can't be resolved, so
    //    fail soft and let Continue Watching render the bare title.
    tracing::debug!(
        show_id,
        "reverse-resolve: unmapped legacy row, no alias source",
    );
    Ok(None)
}

/// Walk `terms` through Kitsu text search and return the first
/// non-music hit whose cour agrees with the term's, persisting the
/// `(show_id → kitsu_id)` reverse mapping so subsequent calls
/// short-circuit through the cache — for a show a history row still
/// carries, and not over a mapping a play stored
/// ([`crate::commands::kitsu_played::store_guess`]). Used by the
/// slug-derived path.
///
/// A single term's search failure skips to the next term; a cache
/// write failure is non-fatal — the resolution still succeeds for
/// this request, the next call just searches again. Music-video hits
/// are skipped so a "music" alias (the YOASOBI "Idol" MV) is never
/// returned or persisted. So is a hit whose titles share too few words
/// with the term — under a third of either side's, with neither's all
/// in the other ([`kitsu_title_words`](crate::commands::kitsu_title_words)):
/// Kitsu answers words it does not carry with its closest entry, and
/// "there is also a hole in the student organization" brings back Here
/// is Greenwood. So is a hit whose slug disagrees with
/// `source_cour`, the cour the source carries, and whose titles do
/// not include the term ([`crate::commands::cour_pairing::hit_agrees`])
/// — the cour read off the stored slug by the
/// caller, since a slug's cour forms include a bare number the
/// term's words would not carry: Kitsu ranking the parent cour first
/// is the poison the mapping guard refuses on the play path, so the
/// resolve passes over it to the entry that agrees and answers none
/// when there is none, rather than binding the slug to the wrong
/// cour for the page to accept as given.
async fn first_kitsu_match(
    state: &AppState,
    show_id: &str,
    source_cour: Option<u32>,
    terms: impl IntoIterator<Item = String>,
) -> Option<KitsuAnimeRef> {
    for term in terms {
        let hits = match state.kitsu.search(&term, SEARCH_PAGE_LIMIT).await {
            Ok(h) => h,
            Err(_) => continue,
        };
        if let Some(first) = hits.into_iter().find(|h| {
            !is_music_subtype(h.subtype.as_deref())
                && crate::commands::cour_pairing::hit_agrees(source_cour, &term, h)
                && crate::commands::kitsu_title_words::shares_words(&[term.as_str()], h)
        }) {
            // The guess answers this request; whether it is stored as
            // the show's mapping is the store's to say — not over a
            // mapping a play stored, and not for a show no longer in
            // history.
            if let Err(e) = crate::commands::kitsu_played::store_guess(state, show_id, &first.id) {
                tracing::warn!(
                    show_id = show_id,
                    kitsu_id = %first.id,
                    error = ?e,
                    "reverse-cache write failed during enrichment resolve",
                );
            }
            return Some(first);
        }
    }
    // Walked every term, nothing matched. Soft-fail.
    None
}

/// Cache-key prefix for the per-show last-watched timestamp. Stamped
/// on every GUI-driven `mark-watched` call; the home-page Continue
/// Watching strip sorts by it descending so the user's most recent
/// play surfaces first regardless of file position. A row with no
/// stamp — its stamp write failed, or an older version wrote it as the
/// stream resolved for a play that never reached mark-watched — falls
/// to the bottom of the strip (still rendered, just demoted).
const WATCHED_AT_PREFIX: &str = crate::cache::families::WATCHED_AT;

pub(crate) fn watched_at_key(show_id: &str) -> String {
    format!("{WATCHED_AT_PREFIX}{show_id}")
}

/// Read the millis-since-epoch wall-clock timestamp for the last
/// marked-watched play of `show_id`. Returns `None` for a show no
/// recorded watch stamped, and for one never played.
pub fn watched_at_get(state: &AppState, show_id: &str) -> Result<Option<i64>> {
    let body = meta_cache_get(&state.cache_pool, &watched_at_key(show_id))?;
    Ok(body.and_then(|s| s.parse::<i64>().ok()))
}

/// Stamp `show_id` with `watched_at_ms`. Re-puts overwrite. Same TTL
/// as the title-match cache (30d) — long enough that the user's
/// recent history isn't churned, short enough that ancient stamps
/// for shows they never replay don't pile up.
pub fn watched_at_put(state: &AppState, show_id: &str, watched_at_ms: i64) -> Result<()> {
    meta_cache_put(
        &state.cache_pool,
        &watched_at_key(show_id),
        &watched_at_ms.to_string(),
        TITLE_MATCH_TTL.as_secs(),
    )
}

/// Return every stamped `(show_id → watched_at_ms)` pair. Frontend
/// fetches this once on home mount, joins against the history list
/// from `/api/history`, and sorts. `meta_cache_list_prefix` filters
/// to non-expired rows.
pub fn watched_at_all(state: &AppState) -> Result<std::collections::HashMap<String, i64>> {
    let rows = crate::cache::meta_cache_list_prefix(&state.cache_pool, WATCHED_AT_PREFIX)?;
    let mut out = std::collections::HashMap::with_capacity(rows.len());
    for (key, body) in rows {
        let show_id = key
            .strip_prefix(WATCHED_AT_PREFIX)
            .unwrap_or(&key)
            .to_string();
        if let Ok(ms) = body.parse::<i64>() {
            out.insert(show_id, ms);
        }
    }
    Ok(out)
}

/// Cache key for one anime's detail row, in one place so the reader
/// and the two writers cannot drift apart.
///
/// v3: `cover_image` is now backfilled from AniList's `bannerImage`
/// when Kitsu's is null. v2 rows have null covers for new ongoing
/// shows; bumping the version forces a refresh.
pub(crate) fn anime_detail_key(id: &str) -> String {
    // v4: the row's lifetime follows the show's status (see
    // `anime_detail_ttl`). v3 rows were all written for a week, so an
    // airing show's row would hold its old status and count for up to
    // seven days after upgrade; re-keying refetches.
    //
    // v5: the banner backfill also reaches AniList by AniList id. v4
    // rows hold null covers for shows only that path can fill — a
    // finished show's for a week — so re-keying refetches them on the
    // next open.
    format!("{}{id}", crate::cache::families::KITSU_ANIME)
}

/// How long a detail row is served. The row carries the show's status
/// and announced episode count, which move while a show airs — it
/// finishes, its count gets corrected — so only a finished show keeps
/// the week; anything else, an unknown status included, a day.
pub(crate) fn anime_detail_ttl(status: Option<&str>) -> u64 {
    crate::cache::ttl::show_row_ttl(status == Some("finished")).as_secs()
}

/// Seed [`kitsu_anime_detail`]'s cache with a ref some other lookup
/// already returned in full. The Watch Later bridge gets one from
/// Kitsu's mappings sideload, and without this the next load would
/// fetch `/anime/:id` again for a card it already held.
///
/// Refs carrying no cover are deliberately NOT written. A cold
/// `kitsu_anime_detail` backfills the banner from AniList before it
/// caches, so seeding a null-cover row here would suppress that
/// backfill for the row's whole lifetime — trading one request for days
/// of blurred-poster fallback on exactly the newer ongoing shows the
/// backfill exists for.
///
/// Kitsu served the ref just now, so the id's gone mark goes with the
/// write, in one step (`kitsu_gone`). Seeding is best-effort: when the
/// mark cannot be taken it stays and nothing is cached, so the next
/// detail read asks Kitsu, and fails the same way while the mark
/// still cannot be deleted.
pub(crate) fn warm_anime_detail_cache(state: &AppState, detail: &KitsuAnimeRef) {
    let body = detail
        .cover_image
        .is_some()
        .then(|| serde_json::to_string(detail).ok())
        .flatten();
    let cache = || {
        if let Some(body) = &body {
            crate::sources::notes::writing_hold(&state.cache_pool, &detail.id, || {
                let _ = meta_cache_put(
                    &state.cache_pool,
                    &anime_detail_key(&detail.id),
                    body,
                    anime_detail_ttl(detail.status.as_deref()),
                );
            });
        }
    };
    let _ = super::kitsu_gone::served_now_then(state, &detail.id, cache, |_| {});
    if let Some(body) = &body {
        // Same pairing the other writer has, and for the same reason:
        // these URLs can be Backblaze presigned links whose signature
        // expires long before the row does. Fetching the bytes now is
        // what stops the card rendering broken artwork later.
        warm_signed_image_urls(state, body);
    }
}

/// The detail page's read: [`kitsu_anime_detail`] plus the AniList
/// banner the trending row remembered for the show, if it listed it.
/// Internal callers skip reading that remembered banner. Those that
/// read through [`kitsu_anime_detail`] still ask AniList for one when
/// Kitsu has no cover, the row is not cached and no answer for the
/// show is at hand; a caller that draws
/// no banner reads through `kitsu_anime_entry`, which asks AniList
/// nothing.
///
/// # Errors
/// Those of [`kitsu_anime_detail`].
pub async fn kitsu_anime_detail_page(state: &AppState, id: &str) -> Result<KitsuAnimeRef> {
    kitsu_anime_detail_page_with_anilist_base(state, id, None).await
}

/// Fetch a single anime by Kitsu id, cached under [`anime_detail_key`].
///
/// # Errors
/// [`crate::error::AniError::InvalidKitsuId`] when `id` is not a Kitsu
/// id; otherwise inherits from
/// [`crate::meta::kitsu::KitsuClient::anime_detail`] on miss.
pub async fn kitsu_anime_detail(state: &AppState, id: &str) -> Result<KitsuAnimeRef> {
    kitsu_anime_detail_with_anilist_base(state, id, None).await
}

/// [`kitsu_anime_detail`] with the AniList endpoint overridable, so
/// tests can point the banner backfill at wiremock. Production passes
/// `None`.
pub(crate) async fn kitsu_anime_detail_page_with_anilist_base(
    state: &AppState,
    id: &str,
    anilist_base: Option<&str>,
) -> Result<KitsuAnimeRef> {
    let mut detail = kitsu_anime_detail_with_anilist_base(state, id, anilist_base).await?;
    super::anilist_banner_memo::attach(&state.cache_pool, &mut detail);
    Ok(detail)
}

/// [`kitsu_anime_detail`] with the AniList endpoint overridable, so
/// tests can point the banner backfill at wiremock. Production passes
/// `None`.
pub(crate) async fn kitsu_anime_detail_with_anilist_base(
    state: &AppState,
    id: &str,
    anilist_base: Option<&str>,
) -> Result<KitsuAnimeRef> {
    anime_detail_read(state, id, anilist_base, |_| {}, Banner::Asked).await
}

/// Kitsu's entry for an anime, for a reader that draws no banner:
/// [`kitsu_anime_detail`] without its question to AniList.
///
/// The kept detail row when there is one. Otherwise Kitsu's answer,
/// with a banner where one is already at hand and AniList asked
/// nothing. Where that leaves nothing a page would still ask AniList
/// for (Kitsu has a cover, or AniList's answer was at hand, a banner
/// or that it has none), the answer is kept as the detail row, as the
/// page would keep it. Where a banner would have to be asked for, the
/// answer is served and not kept: the row is the page's, kept with
/// what AniList says, and one kept here would show the page a show
/// with no banner until it expired.
///
/// `anilist_base` is the address the caller's other reads of AniList
/// take, a test's stub or `None` for the real one. This read asks
/// nothing there. It takes the address so that a read which came to
/// ask would ask where the caller's tests count it.
///
/// # Errors
/// As [`kitsu_anime_detail`].
pub(crate) async fn kitsu_anime_entry(
    state: &AppState,
    id: &str,
    anilist_base: Option<&str>,
) -> Result<KitsuAnimeRef> {
    anime_detail_read(state, id, anilist_base, |_| {}, Banner::AtHand).await
}

/// What a detail read does about a cover Kitsu lacks.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Banner {
    /// AniList is asked for its banner where none is at hand.
    Asked,
    /// Only a banner already at hand is taken. AniList is asked
    /// nothing, and a detail whose banner would have had to be asked
    /// for is not kept.
    AtHand,
}

/// [`kitsu_anime_detail`], running `past_cache` once the cache has
/// missed and before Kitsu is asked — the point a test removes
/// history at to find which moment the read is judged by.
#[cfg(test)]
pub(crate) async fn anime_detail_past_cache(
    state: &AppState,
    id: &str,
    past_cache: impl FnOnce(&AppState),
) -> Result<KitsuAnimeRef> {
    anime_detail_read(state, id, None, past_cache, Banner::Asked).await
}

/// The detail read behind [`kitsu_anime_detail`],
/// [`kitsu_anime_entry`] and the two test seams: the AniList
/// endpoint, and work run between the cache miss and the Kitsu
/// request. `fill` is what the read does about a cover Kitsu lacks.
async fn anime_detail_read(
    state: &AppState,
    id: &str,
    anilist_base: Option<&str>,
    past_cache: impl FnOnce(&AppState),
    fill: Banner,
) -> Result<KitsuAnimeRef> {
    // The routes refuse a non-id before it gets here; the stored
    // mappings the reverse resolver and the cour guard read can
    // predate that rule, and this is where an id becomes a key and a
    // request path.
    let id = crate::kitsu_id::require(id)?;
    // A 404 or 410 is Kitsu answering the entry is gone, which a
    // history row that recorded the id needs to know (kitsu_gone.rs) —
    // unless the history removed the id's show while the read was in
    // flight, which it is from its first step: the cache read.
    let begun = crate::history::guard::epoch(&state.history_path);
    let key = anime_detail_key(id);
    let cached = super::kitsu_gone::served_from_cache(state, id, &key, |body| {
        serde_json::from_str::<KitsuAnimeRef>(body).ok()
    })?;
    if let Some((detail, body)) = cached {
        warm_signed_image_urls(state, &body);
        return Ok(detail);
    }
    past_cache(state);
    // Shared within the state ([`DetailReads`]): the routes share the
    // app's one state, so the show page and the walk share a read, and
    // a held-fill retry's copy of the state joins one (never the
    // reverse, below), while two states (two tests) never share. The AniList endpoint is a test seam; reads aimed
    // at different ones are not the same read. Nor are a read that asks
    // AniList for a banner and one that does not: the page must not be
    // handed the answer of a read that left the banner unasked.
    let running = detail_flight_key(id, anilist_base, fill);
    let fetch = || anime_detail_fetch(state, id, &key, begun, anilist_base, fill);
    let reads = &state.detail_reads.0;
    let (detail, held) =
        if crate::meta::anilist_gate::current_class() == crate::meta::anilist_gate::Class::Retry {
            // A retry takes the answer of a page's read already out, but a
            // read it leads is its own: its banner request goes at a
            // retry's rank, which stands back for every other request and
            // is refused where a page's would be sent, and a page handed
            // that refusal would be served without its banner.
            let led = format!("retry:{running}");
            reads.run_joining(Some(&running), led, fetch).await?
        } else {
            reads.run(running, fetch).await?
        };
    if let Some(e) = &held {
        // Each read sharing the request acts on a banner held back on
        // it in its own task: whichever ran the request, a page that
        // asked is queued a retry, or joins it, and notes its ticket
        // (`held_fill`); a read no page asked for queues nothing.
        super::held_fill::on_unanswered(state, super::held_fill::Fill::Detail, id, anilist_base, e);
    }
    Ok(detail)
}

/// What a detail read in flight is shared under, within its state.
fn detail_flight_key(id: &str, anilist_base: Option<&str>, fill: Banner) -> String {
    format!("{id}:{}:{fill:?}", anilist_base.unwrap_or_default())
}

/// Whether a read of `id`'s detail that asks AniList for its banner
/// (the show page's and the franchise page's) is out now, and how
/// many reads wait on it beside the one running it.
#[cfg(test)]
pub(crate) fn detail_read_out(
    state: &AppState,
    id: &str,
    anilist_base: Option<&str>,
) -> Option<usize> {
    let key = detail_flight_key(id, anilist_base, Banner::Asked);
    let reads = &state.detail_reads.0;
    reads.is_running(&key).then(|| reads.sharing(&key))
}

/// The detail reads in flight in one app state: the show page and the
/// franchise walk asking for one anime's detail at the same time,
/// before either answer is cached, share one request (and its banner
/// backfill).
///
/// A field of the state, so whatever runs on a copy of it shares its
/// original's reads. A held-back banner's retry runs on a copy, which
/// shares the state's cache and its Kitsu; a read of its own would ask
/// Kitsu for what its original is already fetching into that cache.
/// For a retry the sharing runs one way: it joins a page's read, and a
/// page never waits on a read the retry leads ([`anime_detail_read`]).
/// Two states each keep their own, so one test's stalled read holds up
/// no other test's. Nothing is kept once a read's answer is out.
#[derive(Clone, Default)]
pub struct DetailReads(std::sync::Arc<crate::meta::inflight::Inflight<Fetched>>);

impl DetailReads {
    /// None in flight. Production builds one at boot; tests per fixture.
    #[must_use]
    pub fn new() -> Self {
        Self::default()
    }
}

/// What [`anime_detail_fetch`] answers: the detail, and the failure that
/// left its banner unanswered, if one did.
type Fetched = Result<(KitsuAnimeRef, Option<AniError>)>;

/// The part of [`anime_detail_read`] past a cache miss: Kitsu's answer,
/// its banner backfill, and the row cached from them, with the failure
/// that left the banner unanswered, if one did (the row is then not
/// cached). Under [`Banner::AtHand`] AniList is not asked, and a
/// detail whose banner would have had to be asked for is not cached
/// either. A read sharing another's
/// takes this one's answer, gone verdict included: the one request is
/// judged from the moment the read that ran it began, so a read begun
/// later, after a history removal, takes the verdict of a request that
/// may have left before it.
async fn anime_detail_fetch(
    state: &AppState,
    id: &str,
    key: &str,
    begun: crate::history::guard::Epoch,
    anilist_base: Option<&str>,
    fill: Banner,
) -> Fetched {
    let mut detail = state
        .kitsu
        .anime_detail(id)
        .await
        .inspect_err(|e| super::kitsu_gone::note_failure(state, begun, id, e))?;
    // Served, but not published: the row is cached and the mark taken
    // only once the backfill below is done, in one step with this
    // verdict; if a newer read is answered gone first, neither happens
    // and this read reports that answer instead.
    let fetched = super::kitsu_gone::note_fetched(state, id);

    // Banner enrichment: Kitsu cataloguers upload coverImage lazily,
    // so newer ongoing shows often arrive with cover_image=null.
    // Bridge to AniList where banners are user-uploaded reliably.
    // Failures are silent — the detail still loads with the
    // null-cover fallback (blurred poster) on the frontend. Two extra
    // round-trips on cold cache (Kitsu's mappings, then AniList), or
    // three when AniList lacks the MAL id and is asked again by
    // AniList's own id; the result is cached for the detail row's
    // lifetime — when there is one. A lookup that got no answer (a
    // rate limit, a failed request) is not "no banner": the detail is
    // served without one but not kept, so the next read asks again.
    let mut held = None;
    // A banner nobody asked for: not "no banner" either, so the row
    // is not kept.
    let mut unasked = false;
    if detail.cover_image.is_none() {
        // A show the trending row listed already brought its banner
        // with that one request; only an unlisted show asks AniList.
        // A Continue strip's warm may have asked AniList for it too,
        // and kept the answer, banner or none.
        // Taken once: the detail row keeps it from here, for the row's
        // own lifetime, as it keeps an answer it asked for itself.
        let remembered = super::anilist_banner_memo::remembered(&state.cache_pool, id)
            .map(Some)
            .or_else(|| super::anilist_banner_memo::take_warmed(&state.cache_pool, id));
        let banner = match remembered {
            Some(found) => found,
            None if fill == Banner::AtHand => {
                unasked = true;
                None
            }
            None => anilist_banner_for(state, id, anilist_base)
                .await
                .unwrap_or_else(|e| {
                    // No answer: the row is not kept, and a fill the
                    // gate held back is retried once the pause ends,
                    // the page told so, by each read sharing this one
                    // (`anime_detail_read`).
                    held = Some(e);
                    None
                }),
        }
        // AniList can answer with a URL its CDN has said is gone; no
        // cover is better than a dead one, and the renderer's poster
        // treatment takes over without a failed request.
        .filter(|url| !crate::meta::images::is_dead(&state.cache_pool, url));
        if let Some(banner) = banner {
            detail.anilist_banner = Some(banner.clone());
            detail.cover_image = Some(KitsuCoverImage::of_banner(banner));
        }
    }

    let body = serde_json::to_string(&detail).ok();
    super::kitsu_gone::publish_served(state, id, fetched, || {
        if let Some(body) = body.as_ref().filter(|_| held.is_none() && !unasked) {
            let ttl = anime_detail_ttl(detail.status.as_deref());
            crate::sources::notes::writing_hold(&state.cache_pool, id, || {
                let _ = meta_cache_put(&state.cache_pool, key, body, ttl);
            });
        }
    })?;
    if let Some(body) = &body {
        warm_signed_image_urls(state, body);
    }
    Ok((detail, held))
}

/// AniList's `bannerImage` for a Kitsu anime, reached through the
/// ids Kitsu's mappings carry. `Ok(None)` when AniList has no banner;
/// `Err` when a step got no answer — the caller keeps its null-cover
/// fallback either way, and keeps the row only on an answer.
async fn anilist_banner_for(
    state: &AppState,
    kitsu_id: &str,
    anilist_base: Option<&str>,
) -> Result<Option<String>> {
    // Shared with a strip warm asking for the same show's banner.
    super::anilist_banner_fill::banner_for_show(state, kitsu_id, anilist_base).await
}

#[cfg(test)]
#[path = "kitsu_detail_ttl_test.rs"]
mod detail_ttl_tests;

#[cfg(test)]
#[path = "kitsu_title_match_test.rs"]
mod title_match_tests;

#[cfg(test)]
#[path = "kitsu_title_match_version_test.rs"]
mod title_match_version_tests;

#[cfg(test)]
#[path = "kitsu_mapping_version_test.rs"]
mod mapping_version_tests;

#[cfg(test)]
#[path = "kitsu_show_key_test.rs"]
mod show_key_tests;

#[cfg(test)]
#[path = "kitsu_anilist_banner_test.rs"]
mod anilist_banner_tests;

#[cfg(test)]
#[path = "kitsu_banner_test.rs"]
mod banner_tests;

#[cfg(test)]
#[path = "kitsu_detail_shared_test.rs"]
mod detail_shared_tests;

#[cfg(test)]
#[path = "kitsu_entry_test.rs"]
mod entry_tests;

#[cfg(test)]
#[path = "kitsu_episode_page_test.rs"]
mod episode_page_tests;

#[cfg(test)]
#[path = "kitsu_detail_guard_test.rs"]
mod detail_guard_tests;

#[cfg(test)]
#[path = "kitsu_banner_batch_test.rs"]
mod banner_batch_tests;

#[cfg(test)]
mod tests {
    use super::*;
    use crate::app::AppState;
    use crate::meta::kitsu::KitsuClient;
    use crate::proxy::{AppSecret, ProxyOrigin, SessionTable};
    use wiremock::matchers::{method, path, query_param};
    use wiremock::{Mock, MockServer, ResponseTemplate};

    const SEARCH_FIXTURE: &[u8] =
        include_bytes!("../../../tests/fixtures/kitsu/search_one_piece.json");
    const DETAIL_FIXTURE: &[u8] =
        include_bytes!("../../../tests/fixtures/kitsu/anime_one_piece_detail.json");

    pub(super) fn state_with_kitsu_at(uri: &str) -> crate::scratch::Scratch<AppState> {
        let dirs = crate::scratch::dir();
        let state = AppState {
            secret: AppSecret::random(),
            sessions: SessionTable::new(),
            proxy_http: reqwest::Client::new(),
            host_budget: crate::proxy::host_budget::HostBudget::fresh(),
            meta_http: reqwest::Client::new(),
            proxy_origin: ProxyOrigin::new("127.0.0.1", 12_345),
            bundled_bin: None,
            legacy_sweep: crate::legacy_script::SweepReport::default(),
            history_path: dirs.history(),
            providers: crate::provider_set::ProviderSet::for_tests(),
            image_cache_dir: dirs.images(),
            cache_pool: crate::cache::open_in_memory().expect("in-mem pool"),
            kitsu: KitsuClient::with_base(reqwest::Client::new(), uri),
            config_path: dirs.config(),
            state_dir: dirs.state(),
            internal_secret: crate::account::InternalSecret::random(),
            mal_refresh: crate::meta::mal_user::MalRefreshState::new(),
            account_write_locks: crate::commands::account::AccountWriteLocks::new(),
            availability_refreshes:
                crate::commands::availability_refresh::AvailabilityRefreshes::new(),
            ids_reads: crate::commands::IdsReads::new(),
            detail_reads: crate::commands::DetailReads::new(),
            fill_lookups: crate::commands::FillLookups::new(),
            flags: crate::flags::FlagStore::fixed(crate::flags::DECLARED),
        };
        dirs.hold(state)
    }

    #[tokio::test]
    async fn kitsu_anime_detail_caches_after_first_call() {
        let mock = MockServer::start().await;
        Mock::given(method("GET"))
            .and(path("/anime/12"))
            .respond_with(
                ResponseTemplate::new(200)
                    .insert_header("content-type", "application/vnd.api+json")
                    .set_body_bytes(DETAIL_FIXTURE.to_vec()),
            )
            .expect(1)
            .mount(&mock)
            .await;

        let state = state_with_kitsu_at(&mock.uri());
        let first = kitsu_anime_detail(&state, "12").await.unwrap();
        let second = kitsu_anime_detail(&state, "12").await.unwrap();
        assert_eq!(first.canonical_title, "One Piece");
        assert_eq!(first, second);
    }

    #[tokio::test]
    async fn kitsu_trending_caches_after_first_call_and_uses_filter_status_current() {
        let mock = MockServer::start().await;
        Mock::given(method("GET"))
            .and(path("/anime"))
            .and(query_param("filter[status]", "current"))
            .and(query_param("sort", "-userCount"))
            .respond_with(
                ResponseTemplate::new(200)
                    .insert_header("content-type", "application/vnd.api+json")
                    .set_body_bytes(SEARCH_FIXTURE.to_vec()),
            )
            .expect(1)
            .mount(&mock)
            .await;

        let state = state_with_kitsu_at(&mock.uri());
        let first = kitsu_trending(&state).await.expect("ok");
        let second = kitsu_trending(&state).await.expect("ok");
        assert_eq!(first.len(), 5);
        assert_eq!(first, second);
    }

    #[tokio::test]
    async fn kitsu_top_rated_caches_and_filters_by_minimum_average_rating() {
        let mock = MockServer::start().await;
        Mock::given(method("GET"))
            .and(path("/anime"))
            .and(query_param("filter[averageRating]", "70.."))
            .and(query_param("sort", "-averageRating"))
            .respond_with(
                ResponseTemplate::new(200)
                    .insert_header("content-type", "application/vnd.api+json")
                    .set_body_bytes(SEARCH_FIXTURE.to_vec()),
            )
            .expect(1)
            .mount(&mock)
            .await;

        let state = state_with_kitsu_at(&mock.uri());
        let _ = kitsu_top_rated(&state).await.expect("ok");
        let _ = kitsu_top_rated(&state).await.expect("ok");
    }

    #[tokio::test]
    async fn kitsu_episodes_caches_per_page_after_first_call() {
        let mock = MockServer::start().await;
        const EPISODES_FIXTURE: &[u8] =
            include_bytes!("../../../tests/fixtures/kitsu/episodes_one_piece.json");
        Mock::given(method("GET"))
            .and(path("/anime/12/episodes"))
            .and(query_param("page[offset]", "0"))
            .respond_with(
                ResponseTemplate::new(200)
                    .insert_header("content-type", "application/vnd.api+json")
                    .set_body_bytes(EPISODES_FIXTURE.to_vec()),
            )
            .expect(1)
            .mount(&mock)
            .await;

        let state = state_with_kitsu_at(&mock.uri());
        let first = kitsu_episodes(&state, "12", 1).await.expect("ok");
        let second = kitsu_episodes(&state, "12", 1).await.expect("ok");
        assert_eq!(first.len(), 12);
        assert_eq!(first, second, "cache hit returns identical body");
    }

    #[tokio::test]
    async fn a_refreshed_episode_page_skips_and_rewrites_the_cached_one() {
        let mock = MockServer::start().await;
        const EPISODES_FIXTURE: &[u8] =
            include_bytes!("../../../tests/fixtures/kitsu/episodes_one_piece.json");
        Mock::given(method("GET"))
            .and(path("/anime/12/episodes"))
            .and(query_param("page[offset]", "0"))
            .respond_with(
                ResponseTemplate::new(200)
                    .insert_header("content-type", "application/vnd.api+json")
                    .set_body_bytes(EPISODES_FIXTURE.to_vec()),
            )
            .expect(1)
            .mount(&mock)
            .await;
        let state = state_with_kitsu_at(&mock.uri());
        // The page as it was cached before the latest episode was dated.
        crate::cache::meta_cache_put(&state.cache_pool, "kitsu:episodes:12:p1", "[]", 3600)
            .expect("seed");
        let fresh = kitsu_episodes_refresh(&state, "12", 1).await.expect("ok");
        assert_eq!(fresh.len(), 12);
        let stored = kitsu_episodes(&state, "12", 1).await.expect("ok");
        assert_eq!(
            stored, fresh,
            "the plain read serves what the refresh stored"
        );
    }

    #[tokio::test]
    async fn kitsu_episodes_uses_offset_for_higher_pages() {
        let mock = MockServer::start().await;
        const EPISODES_FIXTURE: &[u8] =
            include_bytes!("../../../tests/fixtures/kitsu/episodes_one_piece.json");
        Mock::given(method("GET"))
            .and(path("/anime/12/episodes"))
            .and(query_param("page[offset]", "20"))
            .and(query_param("page[limit]", "20"))
            .respond_with(
                ResponseTemplate::new(200)
                    .insert_header("content-type", "application/vnd.api+json")
                    .set_body_bytes(EPISODES_FIXTURE.to_vec()),
            )
            .expect(1)
            .mount(&mock)
            .await;

        let state = state_with_kitsu_at(&mock.uri());
        let _ = kitsu_episodes(&state, "12", 2).await.expect("ok");
        // Asserted by mock.expect(1) — offset 20 hit exactly once.
    }

    // — Slug lookup ——————————————————————————————————————————————————

    #[tokio::test]
    async fn kitsu_anime_by_slug_returns_some_on_match() {
        // The slug-lookup path exists because Kitsu's filter[text] drops
        // sequels for some titles (Stone Ocean Part 2 isn't in the text-
        // search response, but is reachable via filter[slug]). This test
        // pins the contract: hit /anime?filter[slug]=... → first hit.
        let mock = MockServer::start().await;
        Mock::given(method("GET"))
            .and(path("/anime"))
            .and(query_param("filter[slug]", "stone-ocean-part-2"))
            .respond_with(
                ResponseTemplate::new(200)
                    .insert_header("content-type", "application/vnd.api+json")
                    .set_body_bytes(SEARCH_FIXTURE.to_vec()),
            )
            .expect(1)
            .mount(&mock)
            .await;

        let state = state_with_kitsu_at(&mock.uri());
        let got = kitsu_anime_by_slug(&state, "stone-ocean-part-2")
            .await
            .expect("ok");
        assert!(got.is_some(), "fixture has at least one hit");
    }

    #[tokio::test]
    async fn kitsu_anime_by_slug_caches_after_first_call() {
        let mock = MockServer::start().await;
        Mock::given(method("GET"))
            .and(path("/anime"))
            .and(query_param("filter[slug]", "demon-slayer"))
            .respond_with(
                ResponseTemplate::new(200)
                    .insert_header("content-type", "application/vnd.api+json")
                    .set_body_bytes(SEARCH_FIXTURE.to_vec()),
            )
            .expect(1) // <-- second call must hit the cache, not Kitsu
            .mount(&mock)
            .await;

        let state = state_with_kitsu_at(&mock.uri());
        let first = kitsu_anime_by_slug(&state, "demon-slayer")
            .await
            .expect("ok");
        let second = kitsu_anime_by_slug(&state, "demon-slayer")
            .await
            .expect("ok");
        assert_eq!(first.is_some(), second.is_some());
    }

    // — Title-match cache —————————————————————————————————————————————

    #[test]
    fn title_match_cache_round_trips_for_a_given_title_and_cour() {
        let state = state_with_kitsu_at("http://unused");
        title_match_put(
            &state,
            Some(crate::scraper::provider::ProviderId::TestA),
            "Stone Ocean Part 2",
            2,
            "kitsu-id-42",
        )
        .expect("put ok");
        let got = title_match_get(
            &state,
            Some(crate::scraper::provider::ProviderId::TestA),
            "Stone Ocean Part 2",
            2,
        )
        .expect("get ok");
        assert_eq!(got, Some("kitsu-id-42".to_string()));
    }

    #[test]
    fn title_match_cache_normalizes_whitespace_and_case() {
        // Normalization makes "  STONE OCEAN  PART 2  " hash to the
        // same row as "stone ocean  part 2". (Inner whitespace is left
        // alone — only trim + lowercase — but that's enough to soak
        // up the common variations from the history file.)
        let state = state_with_kitsu_at("http://unused");
        title_match_put(
            &state,
            Some(crate::scraper::provider::ProviderId::TestA),
            "Stone Ocean",
            1,
            "id-1",
        )
        .expect("put");
        let got_lc = title_match_get(
            &state,
            Some(crate::scraper::provider::ProviderId::TestA),
            "stone ocean",
            1,
        )
        .expect("get lowercased");
        let got_padded = title_match_get(
            &state,
            Some(crate::scraper::provider::ProviderId::TestA),
            "  STONE OCEAN  ",
            1,
        )
        .expect("get padded");
        assert_eq!(got_lc, Some("id-1".to_string()));
        assert_eq!(got_padded, Some("id-1".to_string()));
    }

    #[test]
    fn title_match_cache_separates_entries_by_cour() {
        // Cour is part of the key — Stone Ocean Part 1 and Part 2
        // must not collide on the cache row.
        let state = state_with_kitsu_at("http://unused");
        title_match_put(
            &state,
            Some(crate::scraper::provider::ProviderId::TestA),
            "Stone Ocean",
            1,
            "id-part1",
        )
        .expect("put p1");
        title_match_put(
            &state,
            Some(crate::scraper::provider::ProviderId::TestA),
            "Stone Ocean",
            2,
            "id-part2",
        )
        .expect("put p2");
        assert_eq!(
            title_match_get(
                &state,
                Some(crate::scraper::provider::ProviderId::TestA),
                "Stone Ocean",
                1
            )
            .expect("get p1"),
            Some("id-part1".to_string())
        );
        assert_eq!(
            title_match_get(
                &state,
                Some(crate::scraper::provider::ProviderId::TestA),
                "Stone Ocean",
                2
            )
            .expect("get p2"),
            Some("id-part2".to_string())
        );
    }

    #[test]
    fn title_match_cache_returns_none_for_unknown_titles() {
        let state = state_with_kitsu_at("http://unused");
        assert_eq!(
            title_match_get(
                &state,
                Some(crate::scraper::provider::ProviderId::TestA),
                "Nothing here",
                1
            )
            .expect("get ok"),
            None
        );
    }

    #[test]
    fn title_match_cache_overwrites_on_re_put() {
        // When the picker resolves a different kitsu_id later (a
        // re-cataloguing on Kitsu, say), the latest put wins.
        let state = state_with_kitsu_at("http://unused");
        title_match_put(
            &state,
            Some(crate::scraper::provider::ProviderId::TestA),
            "Demon Slayer",
            1,
            "old",
        )
        .expect("put old");
        title_match_put(
            &state,
            Some(crate::scraper::provider::ProviderId::TestA),
            "Demon Slayer",
            1,
            "new",
        )
        .expect("put new");
        assert_eq!(
            title_match_get(
                &state,
                Some(crate::scraper::provider::ProviderId::TestA),
                "Demon Slayer",
                1
            )
            .expect("get"),
            Some("new".to_string())
        );
    }

    // — the provider → kitsu reverse mapping ——————————————————————————————
    //
    // Forward direction (Kitsu canonical_title → the provider show) works
    // through the provider's lenient catalog search. The reverse — taking
    // a title from the history file and finding its Kitsu entry —
    // is broken when the provider has typos (e.g. "Nato: Shippuuden" for
    // Naruto), because Kitsu's text search isn't fuzzy and returns
    // unrelated first hits. So we record the (provider show_id →
    // kitsu_id) pair on every successful play (where we know both
    // ids) and the home page reads it directly by show_id.

    #[test]
    fn a_mapping_stamped_by_the_picker_before_the_titles_ruled_it_is_not_read() {
        // A play stamps the picked show's key with the entry the user
        // asked for. Before titles ruled the pick, Gintama's "Silver
        // Soul Arc - Second Half War" was picked for Shirogane no
        // Tamashii-hen and its key stamped with that entry; the title
        // carries no cour marker, so the cross-cour guard let it
        // through. Nothing in a row says which pick wrote it.
        let state = state_with_kitsu_at("http://unused");
        let key = "hianime:gintama-silver-soul-arc-second-half-war-1157";
        crate::cache::families::undeclared_allowed(|| {
            crate::cache::meta_cache_put(
                &state.cache_pool,
                &format!("allmanga2kitsu:v3:{key}"),
                "14095",
                60,
            )
            .expect("put")
        });
        assert_eq!(allmanga_kitsu_get(&state, key).expect("get ok"), None);
    }

    #[test]
    fn a_mapping_stamped_before_names_vouched_for_countless_picks_is_not_read() {
        // Dragon Ball Super: Ginga Patrol, with no count or year, was
        // resolved to Dragon Ball Super's listing, and a play stamps
        // the picked show's key with the entry asked for: the series'
        // key bound to the sequel. Nothing in a row says which pick
        // wrote it.
        let state = state_with_kitsu_at("http://unused");
        let key = "hianime:dragon-ball-super-1101";
        crate::cache::families::undeclared_allowed(|| {
            crate::cache::meta_cache_put(
                &state.cache_pool,
                &format!("allmanga2kitsu:v4:{key}"),
                "50496",
                60,
            )
            .expect("put")
        });
        assert_eq!(allmanga_kitsu_get(&state, key).expect("get ok"), None);
    }

    #[test]
    fn a_mapping_stamped_before_the_countless_year_vouched_is_not_read() {
        // A subtitled sequel with a year but no count was resolved to
        // the series its searches answer with, a hit its year only
        // tolerated, and a play stamps the picked show's key with the
        // entry asked for: the series' key bound to the sequel, under
        // a title the cross-cour guard has no cour to refuse on.
        let state = state_with_kitsu_at("http://unused");
        let key = "hianime:show-1";
        crate::cache::families::undeclared_allowed(|| {
            crate::cache::meta_cache_put(
                &state.cache_pool,
                &format!("allmanga2kitsu:v5:{key}"),
                "50600",
                60,
            )
            .expect("put")
        });
        assert_eq!(allmanga_kitsu_get(&state, key).expect("get ok"), None);
    }

    #[test]
    fn a_mapping_stamped_before_a_counted_undated_entry_needed_a_name_is_not_read() {
        // An entry with a count and no year took any hit within the
        // count tolerance, and a play stamps the picked show's key with
        // the entry asked for: Girlfriend, Girlfriend's key bound to Mo
        // Du Zhe, under a title the cross-cour guard has no cour to
        // refuse on.
        let state = state_with_kitsu_at("http://unused");
        let key = "hianime:girlfriend-girlfriend-560";
        crate::cache::families::undeclared_allowed(|| {
            crate::cache::meta_cache_put(
                &state.cache_pool,
                &format!("allmanga2kitsu:v6:{key}"),
                "45637",
                60,
            )
            .expect("put")
        });
        assert_eq!(allmanga_kitsu_get(&state, key).expect("get ok"), None);
    }

    #[test]
    fn a_mapping_guessed_before_run_together_words_named_the_entry_is_not_read() {
        // The reverse resolve did not read a key's "rezero" as Kitsu's
        // "re zero": it passed over Re:ZERO Season 2, Kitsu's first hit
        // for the Season 2 key's words, and bound the key to Season 2
        // Part 2, whose slug alone carried the key's cour.
        let state = state_with_kitsu_at("http://unused");
        let key = "hianime:rezero-starting-life-in-another-world-season-2-100";
        crate::cache::families::undeclared_allowed(|| {
            crate::cache::meta_cache_put(
                &state.cache_pool,
                &format!("allmanga2kitsu:v9:{key}"),
                "43247",
                60,
            )
            .expect("put")
        });
        assert_eq!(allmanga_kitsu_get(&state, key).expect("get ok"), None);
    }

    #[test]
    fn a_title_match_guessed_before_a_dash_led_word_reached_kitsu_is_not_read() {
        // The title guess searched Kitsu with the provider's title as
        // typed, a dash before "Starting" and all, which Kitsu read as
        // "without Starting"; and the reverse resolve it falls back to
        // bound the Season 2 key to Season 2 Part 2. Either stored its
        // pick under the title.
        let state = state_with_kitsu_at("http://unused");
        let title = "Re:ZERO -Starting Life in Another World- Season 2";
        crate::cache::families::undeclared_allowed(|| {
            crate::cache::meta_cache_put(
                &state.cache_pool,
                &format!("title-match:v4:hianime:{}:c2", title.to_lowercase()),
                "43247",
                60,
            )
            .expect("put")
        });
        assert_eq!(
            title_match_get(
                &state,
                Some(crate::scraper::provider::ProviderId::Hianime),
                title,
                2
            )
            .expect("get ok"),
            None
        );
    }

    #[test]
    fn a_mapping_stamped_before_an_undated_pick_read_its_genre_is_not_read() {
        // An undated entry's pick read no entry page: a hentai listed
        // under one of the entry's own names could be its pick, and the
        // hentai's key was bound to the entry.
        let state = state_with_kitsu_at("http://unused");
        let key =
            "hianime:muttsuri-dosukebe-tsuyu-gibo-shimai-no-honshitsu-minuite-sex-sanmai-2256";
        crate::cache::families::undeclared_allowed(|| {
            crate::cache::meta_cache_put(
                &state.cache_pool,
                &format!("allmanga2kitsu:v8:{key}"),
                "8404",
                60,
            )
            .expect("put")
        });
        assert_eq!(allmanga_kitsu_get(&state, key).expect("get ok"), None);
    }

    #[test]
    fn a_mapping_stamped_before_a_dated_counted_entry_needed_a_name_is_not_read() {
        // A dated entry with a count took any hit its year and count
        // fit: Medaka Box Abnormal's key bound to HenSemi (TV), under a
        // title the cross-cour guard has no cour to refuse on.
        let state = state_with_kitsu_at("http://unused");
        let key = "hianime:medaka-box-abnormal-4606";
        crate::cache::families::undeclared_allowed(|| {
            crate::cache::meta_cache_put(
                &state.cache_pool,
                &format!("allmanga2kitsu:v7:{key}"),
                "6067",
                60,
            )
            .expect("put")
        });
        assert_eq!(allmanga_kitsu_get(&state, key).expect("get ok"), None);
    }

    #[test]
    fn allmanga_kitsu_cache_round_trips_for_a_given_show_id() {
        let state = state_with_kitsu_at("http://unused");
        allmanga_kitsu_put(&state, "vDTSJHSpYnrkZnAvG", "11469").expect("put ok");
        let got = allmanga_kitsu_get(&state, "vDTSJHSpYnrkZnAvG").expect("get ok");
        assert_eq!(got, Some("11469".to_string()));
    }

    #[test]
    fn allmanga_kitsu_cache_returns_none_for_unknown_show_id() {
        let state = state_with_kitsu_at("http://unused");
        assert_eq!(
            allmanga_kitsu_get(&state, "never-played").expect("get ok"),
            None
        );
    }

    #[test]
    fn allmanga_kitsu_cache_overwrites_on_re_put() {
        // If the user navigates to a different Kitsu entry for the
        // same provider show (e.g. they corrected their pick), the
        // newer mapping wins.
        let state = state_with_kitsu_at("http://unused");
        allmanga_kitsu_put(&state, "abc", "old-kitsu").expect("put old");
        allmanga_kitsu_put(&state, "abc", "new-kitsu").expect("put new");
        assert_eq!(
            allmanga_kitsu_get(&state, "abc").expect("get"),
            Some("new-kitsu".to_string())
        );
    }

    #[test]
    fn allmanga_kitsu_cache_separates_by_show_id() {
        let state = state_with_kitsu_at("http://unused");
        allmanga_kitsu_put(&state, "show-a", "kitsu-a").expect("put a");
        allmanga_kitsu_put(&state, "show-b", "kitsu-b").expect("put b");
        assert_eq!(
            allmanga_kitsu_get(&state, "show-a").expect("get a"),
            Some("kitsu-a".to_string())
        );
        assert_eq!(
            allmanga_kitsu_get(&state, "show-b").expect("get b"),
            Some("kitsu-b".to_string())
        );
    }

    // — resolve_allmanga_show_id: end-to-end orchestration ——————————
    //
    // The chain is: stored reverse mapping → a Kitsu text search built
    // from a slug's own words → cache the result. Exercised against a
    // MockServer whose URI is stamped into the Kitsu client base via
    // `state_with_kitsu_at`. There is no second upstream to stub: the
    // step that once fetched the provider's aliases went away with the
    // provider, so an id that is not slug-shaped now ends the chain
    // rather than starting a fetch.

    #[tokio::test]
    async fn resolve_allmanga_show_id_short_circuits_on_reverse_cache_hit() {
        // When the reverse mapping already exists, no provider or
        // Kitsu HTTP fires — the cached kitsu_id resolves through
        // anime_detail and returns. State has no mock servers
        // attached, so the test verifies the pure cache hit by
        // checking the call returns Some without panicking.
        let mock = MockServer::start().await;
        Mock::given(method("GET"))
            .and(path("/anime/12"))
            .respond_with(
                ResponseTemplate::new(200)
                    .insert_header("content-type", "application/vnd.api+json")
                    .set_body_bytes(DETAIL_FIXTURE.to_vec()),
            )
            .mount(&mock)
            .await;
        let state = state_with_kitsu_at(&mock.uri());
        allmanga_kitsu_put(&state, "ReooPAxPMsHM4KPMY", "12").expect("seed cache");

        let got = resolve_allmanga_show_id(&state, "ReooPAxPMsHM4KPMY", false)
            .await
            .expect("resolve ok");
        assert!(
            got.is_some(),
            "reverse cache hit must short-circuit to a Some(_) response"
        );
        assert_eq!(got.unwrap().id, "12");
    }

    #[tokio::test]
    async fn an_unmapped_legacy_row_fails_soft_without_searching() {
        // No reverse mapping, and the id is not slug-shaped — no
        // numeric tail — so there are no words to search Kitsu with.
        // That is a row from the retired provider, whose alias source
        // went away with it, and the contract is to fail soft: Ok(None)
        // rather than an error, so Continue Watching still renders the
        // bare history title.
        //
        // Kitsu points at a closed port, which is the assertion's other
        // half: reaching it at all would be a connection error, so
        // Ok(None) is also evidence that nothing was searched.
        let state = state_with_kitsu_at("http://127.0.0.1:1");
        let got = resolve_allmanga_show_id(&state, "this-id-will-not-resolve", false).await;
        assert!(
            matches!(got, Ok(None)),
            "an unmapped legacy row resolves to nothing, quietly: {got:?}"
        );
    }

    #[tokio::test]
    async fn resolve_allmanga_show_id_bypass_skips_the_reverse_cache() {
        // The frontend reaches enrichment only after step 0 has already read
        // and REJECTED the reverse row (e.g. a count-incompatible binding). With
        // bypass_cache=true the resolver must NOT short-circuit on that same row,
        // or the just-rejected id round-trips straight back. Cache is seeded and
        // /anime/12 is mocked; bypass means neither is consulted. The id is not
        // slug-shaped, so no search follows either — it is a row from the retired
        // provider, whose alias source went with it, and it fails soft to Ok(None).
        let mock = MockServer::start().await;
        Mock::given(method("GET"))
            .and(path("/anime/12"))
            .respond_with(
                ResponseTemplate::new(200)
                    .insert_header("content-type", "application/vnd.api+json")
                    .set_body_bytes(DETAIL_FIXTURE.to_vec()),
            )
            .mount(&mock)
            .await;
        let state = state_with_kitsu_at(&mock.uri());
        allmanga_kitsu_put(&state, "ReooPAxPMsHM4KPMY", "12").expect("seed cache");

        let got = resolve_allmanga_show_id(&state, "ReooPAxPMsHM4KPMY", true)
            .await
            .expect("resolve ok");
        assert!(
            got.is_none(),
            "bypass must skip the reverse cache; got {got:?}"
        );
    }

    #[tokio::test]
    async fn a_slug_row_resolves_through_kitsu_without_allanime() {
        // History rows from anidb.app's days key on its bare slug
        // ("one-piece-69"). A slug carries its identity in its own
        // words: the resolver derives the Kitsu search text from
        // them and walks Kitsu directly. The mapping persists so
        // the next call short-circuits through the reverse cache.
        let mock = MockServer::start().await;
        Mock::given(method("GET"))
            .and(path("/anime"))
            .and(query_param("filter[text]", "one piece"))
            .respond_with(
                ResponseTemplate::new(200)
                    .insert_header("content-type", "application/vnd.api+json")
                    .set_body_bytes(SEARCH_FIXTURE.to_vec()),
            )
            .mount(&mock)
            .await;
        let td = tempfile::tempdir().expect("tempdir");
        let state = super::show_key_tests::listing(
            state_with_kitsu_at(&mock.uri()),
            td.path(),
            "one-piece-69",
        );

        let got = resolve_allmanga_show_id(&state, "one-piece-69", false)
            .await
            .expect("resolve ok");
        assert_eq!(got.expect("slug rows must resolve").id, "12");
        assert_eq!(
            allmanga_kitsu_get(&state, "one-piece-69")
                .expect("cache read")
                .as_deref(),
            Some("12"),
            "the slug resolve must persist the reverse mapping",
        );
    }

    /// A stored slug names its cour in the slug's own form — a bare
    /// number before the keyword, `foo-2-season-123` — and the words
    /// the search term is made of do not carry it: the title form
    /// reads `Part 2` and not a bare `2 season`, since a bare number
    /// mid-title is a number and nothing more. Read off the term, the
    /// filter sees no cour and accepts Kitsu's parent entry when it
    /// ranks first, persisting the wrong mapping. The cour is read off
    /// the slug the key holds, before it becomes a term, and the hit
    /// that agrees with it is the one bound.
    #[tokio::test]
    async fn a_slug_rows_bare_numeric_cour_is_read_off_the_slug_before_it_becomes_a_term() {
        let hit = |id: &str, slug: &str, title: &str| {
            serde_json::json!({
                "id": id,
                "type": "anime",
                "attributes": {
                    "canonicalTitle": title,
                    "titles": {"en": title},
                    "slug": slug,
                    "subtype": "TV",
                    "status": "finished",
                    "episodeCount": 12,
                    "posterImage": null,
                    "coverImage": null
                }
            })
        };
        let body = serde_json::json!({
            "data": [
                hit("40", "foo", "Foo"),
                hit("41", "foo-2nd-season", "Foo 2nd Season")
            ]
        })
        .to_string();
        let mock = MockServer::start().await;
        Mock::given(method("GET"))
            .and(path("/anime"))
            .and(query_param("filter[text]", "foo 2 season"))
            .respond_with(
                ResponseTemplate::new(200)
                    .insert_header("content-type", "application/vnd.api+json")
                    .set_body_string(body),
            )
            .mount(&mock)
            .await;
        let td = tempfile::tempdir().expect("tempdir");
        let state = super::show_key_tests::listing(
            state_with_kitsu_at(&mock.uri()),
            td.path(),
            "hianime:foo-2-season-123",
        );

        let got = resolve_allmanga_show_id(&state, "hianime:foo-2-season-123", false)
            .await
            .expect("resolve ok");
        assert_eq!(
            got.expect("the second cour resolves").id,
            "41",
            "the hit that agrees with the slug's cour, not the parent Kitsu ranks first"
        );
        assert_eq!(
            allmanga_kitsu_get(&state, "hianime:foo-2-season-123")
                .expect("cache read")
                .as_deref(),
            Some("41"),
            "and that is the mapping persisted"
        );
    }

    #[test]
    fn is_music_subtype_matches_case_insensitively() {
        // The reverse resolve's Kitsu search must skip music-video hits
        // (a YOASOBI "Idol" MV) so it never returns or persists one — no
        // search the app offers carries a music video. Other subtypes and
        // an absent subtype pass.
        assert!(is_music_subtype(Some("music")));
        assert!(is_music_subtype(Some("Music")));
        assert!(!is_music_subtype(Some("TV")));
        assert!(!is_music_subtype(Some("movie")));
        assert!(!is_music_subtype(None));
    }

    // — Watched-at timestamps for Continue Watching ordering ——————————
    //
    // The history file is keyed by show_id and only stores ep_no/title — no
    // timestamps. The file's row order reflects "first time played"
    // (in-place updates don't move rows), so to render Continue Watching
    // most-recently-watched-first we record a per-show_id wall-clock
    // millis timestamp beside it.
    //
    // A play's row and its stamp are written together, once its player
    // opened: by mark-watched, or by a handoff once its player started.
    // So an unstamped row is one whose stamp write failed, which is
    // logged and swallowed because the play itself succeeded, or one an
    // older version wrote as the stream resolved for a play that never
    // reached mark-watched.
    //
    // Not the CLI: its history is a different file and nothing imports
    // from it, so no CLI play can reach this ordering at all.

    #[test]
    fn watched_at_round_trips_for_a_given_show_id() {
        let state = state_with_kitsu_at("http://unused");
        watched_at_put(&state, "vDTSJHSpYnrkZnAvG", 1_700_000_000_000).expect("put");
        let got = watched_at_get(&state, "vDTSJHSpYnrkZnAvG").expect("get");
        assert_eq!(got, Some(1_700_000_000_000));
    }

    #[test]
    fn watched_at_returns_none_for_unstamped_show_id() {
        let state = state_with_kitsu_at("http://unused");
        assert_eq!(
            watched_at_get(&state, "never-played-in-gui").expect("get"),
            None
        );
    }

    #[test]
    fn watched_at_overwrites_on_re_put() {
        // Each new play stamps the latest time, replacing the prior.
        let state = state_with_kitsu_at("http://unused");
        watched_at_put(&state, "abc", 1_700_000_000_000).expect("put 1");
        watched_at_put(&state, "abc", 1_800_000_000_000).expect("put 2");
        assert_eq!(
            watched_at_get(&state, "abc").expect("get"),
            Some(1_800_000_000_000)
        );
    }

    #[test]
    fn watched_at_all_returns_every_stamped_show_id() {
        let state = state_with_kitsu_at("http://unused");
        watched_at_put(&state, "show-a", 1_700_000_000_000).expect("put a");
        watched_at_put(&state, "show-b", 1_800_000_000_000).expect("put b");
        let map = watched_at_all(&state).expect("all");
        assert_eq!(map.get("show-a"), Some(&1_700_000_000_000));
        assert_eq!(map.get("show-b"), Some(&1_800_000_000_000));
    }

    // — bridge_anilist_to_kitsu — AniList → Kitsu via /mappings ─────
    //
    // Renderer reads from KitsuAnimeRef everywhere; the bridge is
    // load-bearing for keeping the existing pipeline (availability
    // filter, hero rotation, click navigation) unchanged.

    use crate::meta::anilist::{AniListAnimeRef, AniListCoverImage, AniListTitle};

    fn anilist_ref(id: u32, mal_id: Option<u32>) -> AniListAnimeRef {
        AniListAnimeRef {
            id,
            id_mal: mal_id,
            title: AniListTitle {
                romaji: Some(format!("Show {id}")),
                english: None,
                native: None,
                user_preferred: Some(format!("Show {id}")),
            },
            cover_image: AniListCoverImage {
                extra_large: None,
                large: None,
                medium: None,
                color: None,
            },
            banner_image: None,
            status: None,
            episodes: None,
            trending: None,
            average_score: None,
        }
    }

    /// Build a /mappings response that bridges `external_id` on
    /// `site` → kitsu anime `kitsu_id` with a synthetic title. Keeps
    /// the test fixtures self-contained without depending on the real
    /// Kitsu fixture files (which are sized for One Piece).
    fn site_mapping_response(site: &str, external_id: u32, kitsu_id: &str, title: &str) -> String {
        format!(
            r##"{{
                "data": [{{
                    "id": "m-{external_id}",
                    "type": "mappings",
                    "attributes": {{
                        "externalSite": "{site}",
                        "externalId": "{external_id}"
                    }},
                    "relationships": {{
                        "item": {{ "data": {{ "type": "anime", "id": "{kitsu_id}" }} }}
                    }}
                }}],
                "included": [{{
                    "id": "{kitsu_id}",
                    "type": "anime",
                    "attributes": {{
                        "canonicalTitle": "{title}",
                        "titles": {{ "en": "{title}" }},
                        "slug": "show-{kitsu_id}",
                        "synopsis": null,
                        "startDate": null,
                        "endDate": null,
                        "episodeCount": null,
                        "averageRating": null,
                        "subtype": "TV",
                        "status": "current",
                        "ageRating": null,
                        "popularityRank": null,
                        "posterImage": null,
                        "coverImage": null
                    }}
                }}]
            }}"##
        )
    }

    fn mapping_response(mal_id: u32, kitsu_id: &str, title: &str) -> String {
        site_mapping_response("myanimelist/anime", mal_id, kitsu_id, title)
    }

    fn empty_mapping_response() -> String {
        r#"{"data":[],"included":[]}"#.to_string()
    }

    #[tokio::test]
    async fn an_entry_without_a_mal_id_bridges_via_its_anilist_id() {
        // AniList indexes some shows MAL doesn't. Kitsu's mappings
        // table carries anilist/anime rows too, so a missing idMal
        // must fall back to the entry's own AniList id instead of
        // dropping the show from the strip.
        let server = MockServer::start().await;
        Mock::given(method("GET"))
            .and(path("/mappings"))
            .and(query_param("filter[externalSite]", "myanimelist/anime"))
            .and(query_param("filter[externalId]", "21"))
            .respond_with(
                ResponseTemplate::new(200).set_body_string(mapping_response(21, "12", "Show A")),
            )
            .mount(&server)
            .await;
        Mock::given(method("GET"))
            .and(path("/mappings"))
            .and(query_param("filter[externalSite]", "anilist/anime"))
            .and(query_param("filter[externalId]", "1"))
            .respond_with(
                ResponseTemplate::new(200).set_body_string(site_mapping_response(
                    "anilist/anime",
                    1,
                    "31",
                    "Show B",
                )),
            )
            .mount(&server)
            .await;
        let state = state_with_kitsu_at(&server.uri());
        let anilist = vec![
            anilist_ref(1, None),     // bridges via anilist/anime
            anilist_ref(2, Some(21)), // bridges via myanimelist/anime
        ];
        let out = bridge_anilist_to_kitsu(&state, anilist).await;
        let ids: Vec<_> = out.iter().map(|r| r.id.as_str()).collect();
        assert_eq!(ids, vec!["31", "12"]);
    }

    #[tokio::test]
    async fn an_unmapped_mal_id_falls_back_to_the_anilist_id() {
        // Kitsu's MAL mapping table lags new seasonal entries (TYBW's
        // fourth cour trended for weeks with no myanimelist/anime
        // row) while the anilist/anime row exists from day one.
        // A MAL miss must retry by AniList id before dropping the
        // season's biggest show from the home strip.
        let server = MockServer::start().await;
        Mock::given(method("GET"))
            .and(path("/mappings"))
            .and(query_param("filter[externalSite]", "myanimelist/anime"))
            .and(query_param("filter[externalId]", "21"))
            .respond_with(
                ResponseTemplate::new(200).set_body_string(mapping_response(21, "12", "Show A")),
            )
            .mount(&server)
            .await;
        Mock::given(method("GET"))
            .and(path("/mappings"))
            .and(query_param("filter[externalSite]", "myanimelist/anime"))
            .and(query_param("filter[externalId]", "99"))
            .respond_with(ResponseTemplate::new(200).set_body_string(empty_mapping_response()))
            .mount(&server)
            .await;
        Mock::given(method("GET"))
            .and(path("/mappings"))
            .and(query_param("filter[externalSite]", "anilist/anime"))
            .and(query_param("filter[externalId]", "2"))
            .respond_with(
                ResponseTemplate::new(200).set_body_string(site_mapping_response(
                    "anilist/anime",
                    2,
                    "31",
                    "Show B",
                )),
            )
            .mount(&server)
            .await;
        let state = state_with_kitsu_at(&server.uri());
        let anilist = vec![anilist_ref(1, Some(21)), anilist_ref(2, Some(99))];
        let out = bridge_anilist_to_kitsu(&state, anilist).await;
        let ids: Vec<_> = out.iter().map(|r| r.id.as_str()).collect();
        assert_eq!(ids, vec!["12", "31"]);
    }

    #[tokio::test]
    async fn an_entry_unmapped_on_both_sites_is_dropped() {
        let server = MockServer::start().await;
        Mock::given(method("GET"))
            .and(path("/mappings"))
            .respond_with(ResponseTemplate::new(200).set_body_string(empty_mapping_response()))
            .mount(&server)
            .await;
        let state = state_with_kitsu_at(&server.uri());
        let out = bridge_anilist_to_kitsu(&state, vec![anilist_ref(7, Some(99))]).await;
        assert!(out.is_empty());
    }

    #[tokio::test]
    async fn bridge_preserves_anilist_ranking() {
        // Order matters — home hero takes the first three with art. AniList's
        // TRENDING_DESC is the SOURCE of the ordering; the bridge
        // shouldn't reshuffle.
        let server = MockServer::start().await;
        for (mal, kitsu, title) in [
            (21, "12", "First"),
            (33, "42", "Second"),
            (50, "77", "Third"),
        ] {
            Mock::given(method("GET"))
                .and(path("/mappings"))
                .and(query_param("filter[externalId]", mal.to_string()))
                .respond_with(
                    ResponseTemplate::new(200).set_body_string(mapping_response(mal, kitsu, title)),
                )
                .mount(&server)
                .await;
        }
        let state = state_with_kitsu_at(&server.uri());
        let anilist = vec![
            anilist_ref(1, Some(21)),
            anilist_ref(2, Some(33)),
            anilist_ref(3, Some(50)),
        ];
        let out = bridge_anilist_to_kitsu(&state, anilist).await;
        let ids: Vec<_> = out.iter().map(|r| r.id.as_str()).collect();
        assert_eq!(ids, vec!["12", "42", "77"]);
    }
}

#[cfg(test)]
#[path = "kitsu_key_test.rs"]
mod key_tests;
