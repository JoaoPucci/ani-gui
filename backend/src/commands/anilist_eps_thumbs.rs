//! Per-episode thumbnail backfill from AniList's `streamingEpisodes`
//! (Crunchyroll listings), used to fill nulls in Kitsu's episode
//! list. Keyed by `kitsu_id` so a cache hit skips BOTH the Kitsu
//! mappings round-trip AND the AniList GraphQL call — the
//! difference between "instant" and "a few seconds" on the home
//! Continue Watching strip after a cold start.
//!
//! The merge rule is "Kitsu wins when present" because Kitsu's
//! episode stills are consistently higher-quality than the
//! Crunchyroll promotional crops AniList carries.

use crate::app::AppState;
use crate::cache::ttl::{show_row_ttl, ANILIST_STREAMING_EPS_NO_IDS_TTL};
use crate::cache::{meta_cache_get, meta_cache_put};
use crate::error::AniError;
use crate::meta::anilist_streaming_eps::StreamingListing;
use crate::meta::kitsu::{KitsuEpisode, KitsuEpisodeThumbnail};

#[path = "anilist_eps_contain.rs"]
mod contain;
#[path = "anilist_eps_fetch.rs"]
mod fetch;
#[path = "anilist_eps_fit.rs"]
mod fit;
use fetch::{fetch_anilist_eps_thumbs, Miss};
#[path = "anilist_eps_titles.rs"]
mod titles;

/// Stable key for the per-show AniList episode-thumbnail backfill.
/// Versioned so a schema change orphans old rows: `v2` caches the
/// whole [`StreamingListing`] (entry titles, AniList's episode count
/// and status) where `v1` cached a bare number → thumbnail map.
pub(crate) fn anilist_eps_thumbs_key(kitsu_id: &str) -> String {
    format!("{}{kitsu_id}", crate::cache::families::ANILIST_EPS_THUMBS)
}

/// Writes the outcome of an AniList lookup to the cache. `Ok(listing)`
/// keeps a settled finished show's for the week and any other's for a
/// day ([`listing_ttl`]); `Err(())` uses the
/// short [`ANILIST_STREAMING_EPS_NO_IDS_TTL`]: a show Kitsu maps to
/// neither tracker. A lookup that got no answer never comes here.
fn cache_anilist_eps_thumbs(
    pool: &crate::cache::SqlitePool,
    kitsu_id: &str,
    outcome: &std::result::Result<StreamingListing, ()>,
) {
    let key = anilist_eps_thumbs_key(kitsu_id);
    let listing = outcome.clone().unwrap_or_default();
    if let Ok(body) = serde_json::to_string(&listing) {
        let settled = crate::commands::show_settled::held_settled(pool, kitsu_id);
        let _ = meta_cache_put(pool, &key, &body, listing_ttl(outcome, settled));
    }
}

/// How long the outcome of an AniList lookup is kept, in seconds
/// ([`show_row_ttl`]). The week only when AniList's status for the
/// media says FINISHED and Kitsu's held detail says the show has
/// `settled` ([`crate::commands::show_settled`]): by then its stills,
/// or its having none, no longer change. Any other show's are asked
/// again daily, an airing show's as its episodes air and a just
/// finished show's while its last stills come in.
fn listing_ttl(outcome: &std::result::Result<StreamingListing, ()>, settled: bool) -> u64 {
    match outcome {
        Ok(listing) => show_row_ttl(listing.finished && settled).as_secs(),
        Err(()) => ANILIST_STREAMING_EPS_NO_IDS_TTL.as_secs(),
    }
}

/// Read-through cache for AniList streamingEpisodes thumbnails keyed
/// by `kitsu_id`. On hit, returns instantly with no network calls.
/// On miss, resolves Kitsu's mappings then fetches AniList, caches an
/// answer (a listing, or no ids to ask with), and returns it.
pub async fn thumbs_for_show(state: &AppState, kitsu_id: &str) -> StreamingListing {
    thumbs_for_show_with_anilist_base(state, kitsu_id, None).await
}

/// [`thumbs_for_show`] with the AniList endpoint overridable, so
/// tests can point the lookup at wiremock. Production passes `None`.
pub(crate) async fn thumbs_for_show_with_anilist_base(
    state: &AppState,
    kitsu_id: &str,
    anilist_base: Option<&str>,
) -> StreamingListing {
    // Two views filling the same show at once — the episode page and a
    // Continue Watching card — share one lookup: one read of Kitsu's
    // mappings, one AniList request. Keyed by the app state as well:
    // the routes share the app's one state, while two states (two tests,
    // or a held-fill retry's clone of the state) never share, so a retry
    // always runs a lookup of its own.
    let shared = format!(
        "{:p}\u{0}{}\u{0}{kitsu_id}",
        std::ptr::from_ref(state),
        anilist_base.unwrap_or("")
    );
    let (listing, held) = THUMBS_IN_FLIGHT
        .run(shared, || {
            thumbs_for_show_once(state, kitsu_id, anilist_base)
        })
        .await;
    if let Some(e) = &held {
        // Each caller sharing the lookup acts on a listing held back on
        // it in its own task: whichever ran the lookup, a page that
        // asked is queued a retry, or joins it, and notes its ticket; a
        // lookup no page asked for queues nothing (`held_fill`).
        crate::commands::held_fill::on_unanswered(
            state,
            crate::commands::held_fill::Fill::Thumbs,
            kitsu_id,
            anilist_base,
            e,
        );
    }
    // A page served while the show's retry is pending waits on it too,
    // whatever its own lookup met.
    crate::commands::held_fill::note_pending(
        state,
        crate::commands::held_fill::Fill::Thumbs,
        kitsu_id,
        anilist_base,
    );
    listing
}

/// The thumbnail lookups in flight, by show.
static THUMBS_IN_FLIGHT: std::sync::LazyLock<crate::meta::inflight::Inflight<Looked>> =
    std::sync::LazyLock::new(Default::default);

/// What [`thumbs_for_show_once`] answers: the listing, and AniList's
/// failure when the lookup got no answer from it.
type Looked = (StreamingListing, Option<AniError>);

/// One read-through of the show's thumbnail listing, with AniList's
/// failure when it got no answer, for each caller sharing it to act on.
async fn thumbs_for_show_once(
    state: &AppState,
    kitsu_id: &str,
    anilist_base: Option<&str>,
) -> Looked {
    let key = anilist_eps_thumbs_key(kitsu_id);
    if let Ok(Some(body)) = meta_cache_get(&state.cache_pool, &key) {
        if let Ok(listing) = serde_json::from_str::<StreamingListing>(&body) {
            return (listing, None);
        }
    }
    match fetch_anilist_eps_thumbs(state, kitsu_id, anilist_base).await {
        // A step that got no answer says nothing about the show:
        // nothing is kept. A lookup the gate held back is retried once
        // the pause ends, for each page sharing it
        // (`thumbs_for_show_with_anilist_base`); otherwise the next view
        // asks again.
        Err(Miss::Unanswered(held)) => (StreamingListing::default(), held),
        outcome => {
            let outcome = outcome.map_err(|_| ());
            cache_anilist_eps_thumbs(&state.cache_pool, kitsu_id, &outcome);
            (outcome.unwrap_or_default(), None)
        }
    }
}

/// Returns `true` when at least one episode in the page has a
/// numeric `number` and a missing `thumbnail.original` — i.e. the
/// only shape AniList's backfill can actually fill. Lets the caller
/// short-circuit the whole `thumbs_for_show` round-trip on pages
/// where Kitsu already covers every row, sparing the cold-cache
/// `/mappings` + AniList rate-limit cost when no merge would land.
pub fn needs_backfill(eps: &[KitsuEpisode]) -> bool {
    eps.iter().any(|ep| {
        ep.number.is_some()
            && ep
                .thumbnail
                .as_ref()
                .and_then(|t| t.original.as_ref())
                .is_none()
    })
}

/// Backfill `thumbnail.original` on Kitsu episodes from the AniList
/// streaming listing. Kitsu always wins when present. Episodes
/// without a `number` can't be matched and pass through unchanged,
/// and a listing that does not describe the show ([`fit::listing_fits`])
/// fills nothing — the page keeps its placeholder stills.
pub fn merge_thumbs(eps: Vec<KitsuEpisode>, anilist: &StreamingListing) -> Vec<KitsuEpisode> {
    if !fit::listing_fits(anilist, &eps) {
        return eps;
    }
    eps.into_iter()
        .map(|mut ep| {
            let already_has_thumb = ep
                .thumbnail
                .as_ref()
                .and_then(|t| t.original.as_ref())
                .is_some();
            if already_has_thumb {
                return ep;
            }
            let Some(num) = ep.number else { return ep };
            if let Some(url) = anilist.entries.get(&num).and_then(|e| e.thumbnail.as_ref()) {
                ep.thumbnail = Some(KitsuEpisodeThumbnail {
                    original: Some(url.clone()),
                });
            }
            ep
        })
        .collect()
}

/// [`merge_thumbs`] for `eps`, Kitsu's page `page` of the show. On a
/// page of a list Kitsu numbers on from an earlier season
/// ([`crate::foundation::episodes::page_numbered_on`], against
/// AniList's count), a row's number is another episode's than a listing
/// numbered within its count gives it, so such a listing fills nothing
/// there: it is the season's, numbered from 1, or a sequel's copy of
/// the season before, and its shape does not say which. A listing
/// numbering past its count, as one numbered on as Kitsu numbers it
/// does, fills by number, as everywhere else.
pub fn merge_thumbs_on(
    eps: Vec<KitsuEpisode>,
    page: u32,
    anilist: &StreamingListing,
) -> Vec<KitsuEpisode> {
    let size = usize::from(crate::commands::kitsu::EPISODES_PAGE_LIMIT);
    let on = crate::foundation::episodes::page_numbered_on(page, &eps, size, anilist.episodes);
    let within_count = anilist.episodes.is_some_and(|count| {
        anilist
            .entries
            .last_key_value()
            .is_none_or(|(highest, _)| *highest <= count)
    });
    if on && within_count {
        return eps;
    }
    merge_thumbs(eps, anilist)
}

#[cfg(test)]
#[path = "anilist_eps_thumbs_test.rs"]
mod tests;

#[cfg(test)]
#[path = "anilist_eps_thumbs_prop_test.rs"]
mod prop_tests;
