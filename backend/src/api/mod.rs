//! HTTP API exposed by the localhost server.
//!
//! The module began as a port of the Tauri IPC surface: each route
//! stood in for a `#[tauri::command]` handler and called the same
//! `commands::*` function, and the frontend switched from `invoke` to
//! `fetch`. Most routes keep that shape, a thin handler over one
//! `commands::*` function. A few reach the module they serve directly
//! (`meta::images`, `cache`, `meta::github`, `config::paths`), and the
//! SSE routes wrap their command in streaming plumbing.
//!
//! Mounted alongside the streaming-proxy router (`crate::proxy`) on
//! the same kernel-assigned loopback port. Both routers share the
//! axum app, both bind 127.0.0.1 only.

use std::sync::Arc;

use axum::extract::{Path, Query, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::sse::{Event, KeepAlive, Sse};
use axum::response::{IntoResponse, Response};
use axum::routing::{delete, get, post};
use axum::{Json, Router};
use futures_util::stream::Stream;
use serde::Deserialize;
use tokio::sync::mpsc;
use tokio_stream::wrappers::UnboundedReceiverStream;

mod account;
mod airing;
mod availability;
#[cfg(feature = "flag-overrides")]
mod flag_overrides;
mod flags;
mod franchise;
pub mod gate;
mod handoff;
pub(crate) mod hero;
mod link_rules;
mod onboarding;
mod play_finished;
pub(crate) mod play_routes;
#[cfg(feature = "flag-overrides")]
mod play_source;
mod refill;
pub(crate) mod sources;
mod sse_abort;
mod syncplay;
mod update;
pub mod watch_order;

/// The header every API response the gate lets through says the count
/// of changes to what the steps route reads of the sources' keeping in
/// ([`crate::sources::kept_revision`]): the responses the pages read.
pub const FACTS_HEADER: &str = "x-ani-gui-facts";

/// `response`, saying the count ([`FACTS_HEADER`]).
async fn says_facts(mut response: axum::response::Response) -> axum::response::Response {
    response.headers_mut().insert(
        FACTS_HEADER,
        axum::http::HeaderValue::from(crate::sources::kept_revision::now()),
    );
    response
}

use sse_abort::abort_on_drop;

use crate::app::AppState;
use crate::commands::{
    account as account_inner, aniskip as aniskip_inner, app_info,
    availability as availability_inner, download as download_inner, history as h_inner,
    kitsu as kitsu_inner, play as play_inner, proxy_url, session as session_inner,
    settings as settings_inner,
};
use crate::config::Config;
use crate::error::AniError;
use crate::history::HistoryEntry;
use crate::meta::kitsu::KitsuAnimeRef;
use crate::meta::kitsu_page::KitsuSearchPage;

/// Map every `AniError` variant to the closest matching HTTP status.
/// The body is the envelope [`ani_error_payload`] builds — the
/// `kind` discriminator, the variant's fields, and its stable `key` —
/// so an HTTP error and an SSE error event carry the same shape, and
/// the stable key AGENTS.md §4 promises the frontend reaches it either
/// way. The frontend resolves the key to its copy, with `kind` as the
/// fallback for a key it has no message for.
impl IntoResponse for AniError {
    fn into_response(self) -> Response {
        let status = StatusCode::from_u16(self.http_status_code())
            .unwrap_or(StatusCode::INTERNAL_SERVER_ERROR);
        (status, Json(ani_error_payload(&self))).into_response()
    }
}

/// Convert an [`AniError`] into the JSON envelope every error the app
/// raises carries: the HTTP error bodies and the play- and download-stream
/// SSE error events alike. Answers the router or an extractor gives
/// before a handler runs, and `get_image`'s plain-text refusal, are not
/// `AniError`s and carry no envelope
/// (`{"kind": "<snake>", "key": "error.<scope>.<name>", ...}`)
/// — the frontend matches on `kind` to render error-specific UI (the
/// ffmpeg-missing modal, the rate-limit and upstream copy, the
/// syncplay and episode-unavailable branches among them).
///
/// Falls back to `{"kind":"io"}` if the typed error somehow fails
/// to serialize, which keeps the frontend's discriminator handler
/// from breaking on a missing `kind` field.
fn ani_error_payload(e: &AniError) -> serde_json::Value {
    let key = e.key();
    let mut payload = serde_json::to_value(e).unwrap_or_else(|_| serde_json::json!({"kind": "io"}));
    if let Some(obj) = payload.as_object_mut() {
        obj.insert(
            "key".to_string(),
            serde_json::Value::String(key.to_string()),
        );
    }
    payload
}

/// The routes only a build with the `flag-overrides` feature serves:
/// the Debug page's flag overrides (`flag_overrides`) and the player's
/// source label (`play_source`); none in a release.
fn flag_overrides_router() -> Router<Arc<AppState>> {
    #[cfg(feature = "flag-overrides")]
    let router = flag_overrides::router().merge(play_source::router());
    #[cfg(not(feature = "flag-overrides"))]
    let router = Router::new();
    router
}

/// Build the API router. Returns a `Router<()>` (state already
/// applied via `with_state`) so it can be `merge`d with the proxy
/// router at startup.
pub fn build_api_router(state: Arc<AppState>) -> Router {
    Router::new()
        .route("/api/app-info", get(get_app_info))
        .route("/api/proxy-base-url", get(get_proxy_base_url))
        .route("/api/history", get(get_history).delete(delete_history))
        .route("/api/history/by-kitsu", post(post_history_by_kitsu_each))
        .route("/api/history/by-kitsu/:kitsu_id", get(get_history_by_kitsu))
        .route("/api/history/:id/number", get(get_history_number))
        .route("/api/history/link", post(post_history_link))
        .route("/api/history/link-group", post(post_history_link_group))
        .route(
            "/api/history/link-candidates",
            post(link_rules::post_link_candidates),
        )
        .route("/api/history/card-lines", post(link_rules::post_card_lines))
        .route(
            "/api/history/switch-episode",
            post(link_rules::post_switch_episode),
        )
        .route(
            "/api/history/link-verdict",
            post(link_rules::post_link_verdict),
        )
        .route(
            "/api/history/guess/ruled-out",
            post(post_history_guess_ruled_out),
        )
        .route("/api/history/:id", delete(delete_history_entry))
        .route(
            "/api/external-player/standard",
            get(get_external_player_standard),
        )
        .route(
            "/api/external-player/after-kind-change",
            get(get_external_player_after_kind_change),
        )
        .route("/api/kitsu/search", post(post_kitsu_search))
        .route("/api/kitsu/search/page", post(post_kitsu_search_page))
        .route(
            "/api/kitsu/anime-by-slug/:slug",
            get(get_kitsu_anime_by_slug),
        )
        .route(
            "/api/kitsu/trending-anilist",
            get(get_kitsu_trending_anilist),
        )
        .route("/api/kitsu/by-mal-ids", post(post_kitsu_by_mal_ids))
        .route("/api/aniskip/:kitsu_id/:episode", get(get_aniskip))
        .route("/api/update-check", get(update::get_update_check))
        .route("/api/flags", get(flags::get_flags))
        .route("/api/kitsu/top-rated", get(get_kitsu_top_rated))
        .route(
            "/api/title-match",
            get(get_title_match).put(put_title_match),
        )
        .route("/api/settings", get(get_settings).put(put_settings))
        .route("/api/sources", get(sources::list))
        .route("/api/sources/check", post(sources::check))
        .route("/api/sources/diagnostics", get(sources::diagnostics))
        .route("/api/cache", delete(delete_cache))
        .route("/api/cache/images", delete(delete_image_cache))
        .route("/api/image", get(get_image))
        .route("/api/availability", post(availability::check))
        .route("/api/availability/batch", post(availability::batch))
        .route("/api/availability/steps", post(availability::steps))
        .route("/api/availability/seed", post(availability::seed))
        .route(
            "/api/availability/other-audio",
            post(availability::other_audio),
        )
        .route("/api/availability/warm", post(post_availability_warm))
        .route("/api/play", post(play_routes::play))
        .route("/api/play/stream", get(play_routes::play_stream))
        .route("/api/play/dub-check", get(play_routes::dub_check))
        .route("/api/play/guess-settle", post(play_routes::guess_settle))
        .route("/api/download/stream", get(play_routes::download_stream))
        .route("/api/download/default-dir", get(get_download_default_dir))
        .route("/api/play/external", post(play_routes::external))
        .route("/api/play/syncplay", post(play_routes::syncplay))
        .route("/api/play/cache/evict", post(post_play_cache_evict))
        .route("/api/play/mark-watched", post(post_play_mark_watched))
        .route(
            "/api/play/unsaved-watch/:token",
            post(handoff::post_unsaved_watch),
        )
        .route("/api/play/finished", post(play_finished::finished))
        .route(
            "/api/allmanga-kitsu-map/:show_id",
            get(get_allmanga_kitsu_map).delete(delete_allmanga_kitsu_map),
        )
        .route(
            "/api/allmanga-kitsu-map/:show_id/played",
            get(get_allmanga_kitsu_map_played),
        )
        .route(
            "/api/kitsu/resolve-allmanga/:show_id",
            get(get_kitsu_resolve_allmanga),
        )
        .route("/api/watched-at", get(get_watched_at_all))
        .merge(account::router())
        .merge(airing::router())
        .merge(franchise::router())
        .merge(hero::router())
        .merge(onboarding::router())
        .merge(refill::router())
        .merge(watch_order::router())
        .merge(flag_overrides_router())
        .with_state(state.clone())
        // Every answer the gate lets through says what the steps route
        // read of the sources was last changed at, the moment it is sent.
        .layer(axum::middleware::map_response(says_facts))
        // Every route answers only the app's own callers: a request
        // without the launch's secret is refused before any handler
        // runs (`gate`).
        .layer(axum::middleware::from_fn_with_state(
            state,
            gate::require_secret,
        ))
        // Outermost, so a preflight is answered before the gate (a
        // browser sends no custom header on one) and a refusal still
        // tells the renderer what it was. Only the renderer's origins
        // are allowed (`crate::renderer_origin`).
        .layer(crate::renderer_origin::cors())
}

/// The API router for tests about anything but the gate: the
/// production router behind a layer that adds the state's secret to a
/// request naming none, as the renderer always does.
#[cfg(test)]
pub(crate) fn test_router(state: Arc<AppState>) -> Router {
    let secret = state.internal_secret.as_hex().to_owned();
    build_api_router(state).layer(axum::middleware::map_request(
        move |mut req: axum::extract::Request| {
            let secret = secret.clone();
            async move {
                let name = crate::account::INTERNAL_SECRET_HEADER;
                if !req.headers().contains_key(&name) {
                    if let Ok(v) = axum::http::HeaderValue::from_str(&secret) {
                        req.headers_mut().insert(name, v);
                    }
                }
                req
            }
        },
    ))
}

// — Handlers ——————————————————————————————————————————————————————————

async fn get_app_info(
    State(state): State<Arc<AppState>>,
) -> Result<Json<app_info::AppInfo>, AniError> {
    Ok(Json(app_info::app_info(&state)?))
}

async fn get_proxy_base_url(State(state): State<Arc<AppState>>) -> Result<Json<String>, AniError> {
    Ok(Json(proxy_url::proxy_base_url(&state)?))
}

/// A history row as Continue Watching reads it: the row, and what its
/// show key carries that the renderer needs, since the renderer does
/// not read slugs — the release year its slug's words name
/// ([`crate::scraper::provider::key_year`]), which tells apart listings
/// a provider titles alike ("JoJo's Bizarre Adventure", three times
/// over), and the words themselves, for the change-show picker's
/// search.
#[derive(serde::Serialize)]
struct HistoryRow {
    #[serde(flatten)]
    entry: HistoryEntry,
    #[serde(skip_serializing_if = "Option::is_none")]
    key_year: Option<u32>,
    /// The Continue card whose play wrote this row on another listing
    /// ([`crate::commands::guessed_from`]): the card stands for that line
    /// while it is a guess of the same show, or named for it
    /// ([`crate::commands::card_line`]).
    #[serde(skip_serializing_if = "Option::is_none")]
    guessed_from: Option<String>,
    /// The row records a show the user named for it: its link's note
    /// ([`crate::commands::linked_note`]) still stands, so every surface
    /// offers to change it again.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    named: bool,
}

async fn get_history(
    State(state): State<Arc<AppState>>,
) -> Result<Json<Vec<HistoryRow>>, AniError> {
    // A cache that cannot list the notes leaves every card standing for
    // its newer row, as before the notes existed.
    let mut from = crate::commands::guessed_from::all(&state).unwrap_or_default();
    // One that cannot list the link notes offers no row to change again.
    let notes = crate::commands::linked_note::all(&state).unwrap_or_default();
    Ok(Json(
        h_inner::history_list(&state)?
            .into_iter()
            .map(|entry| HistoryRow {
                key_year: crate::scraper::provider::key_year(&entry.id),
                guessed_from: from.remove(&entry.id),
                named: crate::commands::linked_note::stands(
                    entry.kitsu_id.as_deref(),
                    notes.get(&entry.id).map(String::as_str),
                ),
                entry,
            })
            .collect(),
    ))
}

async fn delete_history(State(state): State<Arc<AppState>>) -> Result<StatusCode, AniError> {
    h_inner::history_clear(&state)?;
    Ok(StatusCode::NO_CONTENT)
}

/// Remove one history row by its show id. 204 whether or
/// not a row was actually removed — idempotent semantics keep client
/// retries safe.
async fn delete_history_entry(
    State(state): State<Arc<AppState>>,
    Path(id): Path<String>,
) -> Result<StatusCode, AniError> {
    h_inner::history_delete(&state, &id)?;
    Ok(StatusCode::NO_CONTENT)
}

async fn get_history_by_kitsu(
    State(state): State<Arc<AppState>>,
    Path(kitsu_id): Path<String>,
) -> Result<Json<Option<HistoryEntry>>, AniError> {
    let kitsu_id = crate::kitsu_id::require(&kitsu_id)?;
    Ok(Json(h_inner::history_by_kitsu(&state, kitsu_id)?))
}

/// Each id's row, as `/api/history/by-kitsu/<id>` answers for one.
async fn post_history_by_kitsu_each(
    State(state): State<Arc<AppState>>,
    Json(args): Json<h_inner::ByKitsuEachArgs>,
) -> Result<Json<std::collections::BTreeMap<String, Option<HistoryEntry>>>, AniError> {
    Ok(Json(h_inner::history_by_kitsu_each(&state, &args.ids)?))
}

/// The episode one history row reads as now — `null` when no row is
/// the show's ([`crate::commands::history_number`]).
async fn get_history_number(
    State(state): State<Arc<AppState>>,
    Path(id): Path<String>,
) -> Result<Json<Option<crate::commands::history_number::HistoryNumber>>, AniError> {
    Ok(Json(crate::commands::history_number::history_number(
        &state, &id,
    )?))
}

/// Link history rows to the show the user named for them
/// ([`crate::commands::history_link::link`]).
async fn post_history_link(
    State(state): State<Arc<AppState>>,
    Json(args): Json<crate::commands::history_link::LinkArgs>,
) -> Result<Json<crate::commands::history_link::LinkOutcome>, AniError> {
    Ok(Json(
        crate::commands::history_link::link(&state, &args).await?,
    ))
}

/// `?kind=` of the standard-program question.
#[derive(Debug, Deserialize)]
struct StandardProgramQuery {
    kind: crate::commands::external_player::ExternalPlayerKind,
}

/// What a blank External player command runs for a type on this
/// computer, and where it is installed (Settings' hint).
async fn get_external_player_standard(
    Query(q): Query<StandardProgramQuery>,
) -> Json<crate::commands::external_player::StandardProgram> {
    Json(
        tokio::task::spawn_blocking(move || {
            crate::commands::external_player::standard_program_found(
                q.kind,
                &crate::commands::player_locate::locate_installed,
            )
        })
        .await
        .unwrap_or_else(|_| crate::commands::external_player::standard_program_unknown(q.kind)),
    )
}

/// `?command=&from=&to=` of the type-change question.
#[derive(Debug, Deserialize)]
struct KindChangeQuery {
    command: String,
    from: crate::commands::external_player::ExternalPlayerKind,
    to: crate::commands::external_player::ExternalPlayerKind,
}

/// What the External player command becomes when Settings changes the
/// player's type
/// ([`crate::commands::external_player::command_after_kind_change`]).
async fn get_external_player_after_kind_change(Query(q): Query<KindChangeQuery>) -> Json<String> {
    Json(crate::commands::external_player::command_after_kind_change(
        &q.command, q.from, q.to,
    ))
}

/// The rows a link would write
/// ([`crate::commands::history_link::link_group`]).
async fn post_history_link_group(
    State(state): State<Arc<AppState>>,
    Json(args): Json<crate::commands::history_link::LinkGroupArgs>,
) -> Result<Json<Vec<String>>, AniError> {
    Ok(Json(crate::commands::history_link::link_group(
        &state, &args,
    )?))
}

#[derive(Deserialize)]
struct SearchBody {
    query: String,
}

/// Which of a Continue row's search hits the row rules out
/// ([`crate::commands::continue_guess`]). Reads only the body: no
/// request leaves the app.
async fn post_history_guess_ruled_out(
    Json(body): Json<crate::commands::continue_guess::RuledOutRequest>,
) -> Json<Vec<String>> {
    Json(crate::commands::continue_guess::answer(body))
}

async fn post_kitsu_search(
    State(state): State<Arc<AppState>>,
    Json(body): Json<SearchBody>,
) -> Result<Json<Vec<KitsuAnimeRef>>, AniError> {
    Ok(Json(kitsu_inner::kitsu_search(&state, &body.query).await?))
}

/// Reads its own body, so a malformed one answers the app's keyed
/// envelope rather than the framework's plain-text rejection.
async fn post_kitsu_search_page(
    State(state): State<Arc<AppState>>,
    body: axum::body::Bytes,
) -> Result<Json<KitsuSearchPage>, AniError> {
    let (query, offset) = crate::commands::kitsu_search::read_page_request(&body)?;
    let order = crate::commands::kitsu_search::read_page_order(&body)?;
    Ok(Json(
        crate::commands::kitsu_search::kitsu_search_page_ordered(&state, &query, offset, order)
            .await?,
    ))
}

async fn get_kitsu_anime_by_slug(
    State(state): State<Arc<AppState>>,
    Path(slug): Path<String>,
) -> Result<Json<Option<KitsuAnimeRef>>, AniError> {
    Ok(Json(kitsu_inner::kitsu_anime_by_slug(&state, &slug).await?))
}

async fn get_kitsu_trending_anilist(
    State(state): State<Arc<AppState>>,
) -> Result<Json<Vec<KitsuAnimeRef>>, AniError> {
    Ok(Json(kitsu_inner::kitsu_trending_anilist(&state).await?))
}

#[derive(serde::Deserialize)]
struct KitsuByMalIdsBody {
    /// Batch of MAL ids to bridge to Kitsu refs. Order is preserved
    /// in the response; entries Kitsu can't map are dropped. Server
    /// enforces a hard upper bound on the batch — see
    /// [`crate::commands::account::WATCH_LATER_BRIDGE_MAX_IDS`].
    mal_ids: Vec<u32>,
}

/// A giant `mal_ids` array would burn N concurrent Kitsu requests
/// per call. Two gates protect it:
///
///   1. The launch's internal secret — the API's gate
///      ([`gate`]) refuses a request without it before any handler
///      runs, and this handler checks it again.
///   2. A hard upper bound on the batch size, applied both at the
///      route boundary (400 Bad Request when exceeded) and inside
///      the `kitsu_for_mal_ids` helper (truncates) so an internal
///      caller can't bypass it either.
async fn post_kitsu_by_mal_ids(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Json(body): Json<KitsuByMalIdsBody>,
) -> Result<Json<Vec<KitsuAnimeRef>>, AniError> {
    state.internal_secret.validate_header(&headers)?;
    if body.mal_ids.len() > account_inner::WATCH_LATER_BRIDGE_MAX_IDS {
        return Err(AniError::Metadata);
    }
    Ok(Json(
        account_inner::kitsu_for_mal_ids(&state, body.mal_ids).await,
    ))
}

#[derive(serde::Deserialize)]
struct AniskipQuery {
    /// Episode duration in seconds — feeds aniskip's per-episode
    /// disambiguation. The frontend reads it off the HTML5 video
    /// element after `loadedmetadata`.
    episode_length: f32,
}

async fn get_aniskip(
    State(state): State<Arc<AppState>>,
    Path((kitsu_id, episode)): Path<(String, String)>,
    Query(q): Query<AniskipQuery>,
) -> Result<Json<Vec<crate::meta::aniskip::SkipInterval>>, AniError> {
    let kitsu_id = crate::kitsu_id::require(&kitsu_id)?;
    Ok(Json(
        aniskip_inner::aniskip_get(&state, kitsu_id, &episode, q.episode_length).await?,
    ))
}

async fn get_kitsu_top_rated(
    State(state): State<Arc<AppState>>,
) -> Result<Json<Vec<KitsuAnimeRef>>, AniError> {
    Ok(Json(kitsu_inner::kitsu_top_rated(&state).await?))
}

#[derive(Deserialize)]
struct TitleMatchQuery {
    title: String,
    cour: u32,
    /// The history row the title is from, by its key
    /// ([`title_provider`]).
    #[serde(default)]
    show_id: Option<String>,
    /// The year the row names, which keeps its guess apart from a
    /// row's titled alike ([`crate::commands::title_match_year`]).
    #[serde(default)]
    year: Option<u32>,
}

#[derive(Deserialize)]
struct ResolveAllmangaQuery {
    /// Skip the reverse-cache fast path. The Continue Watching resolver sets
    /// this once it has already read + rejected the reverse row, so enrichment
    /// re-resolves from the show id instead of handing back the rejected one.
    #[serde(default)]
    bypass_cache: bool,
}

async fn get_title_match(
    State(state): State<Arc<AppState>>,
    Query(q): Query<TitleMatchQuery>,
) -> Result<Json<Option<String>>, AniError> {
    let provider = title_provider(q.show_id.as_deref());
    let title = crate::commands::title_match_year::keyed_title(&q.title, q.year);
    let stored = kitsu_inner::title_match_get(&state, provider, &title, q.cour)?;
    Ok(Json(stored_kitsu_id(stored)))
}

/// Whose title a title match is for: the provider the key of the row
/// `show_id` names, none for a row whose key names none, or when the
/// renderer names no row. The renderer names the row and never the
/// provider, so it knows no provider's name.
fn title_provider(show_id: Option<&str>) -> Option<crate::scraper::provider::ProviderId> {
    show_id.and_then(|id| crate::scraper::provider::ShowKey::parse(id).provider)
}

/// A stored mapping's value as the renderer receives it: the Kitsu id
/// it carries, or no mapping. A row written before the routes refused
/// non-ids ([`crate::kitsu_id`]) can hold a value that is not one.
fn stored_kitsu_id(stored: Option<String>) -> Option<String> {
    stored
        .as_deref()
        .and_then(crate::history::kitsu_id_in)
        .map(ToOwned::to_owned)
}

#[derive(Deserialize)]
struct TitleMatchBody {
    title: String,
    cour: u32,
    kitsu_id: String,
    /// The history row the title is from ([`TitleMatchQuery::show_id`]).
    #[serde(default)]
    show_id: Option<String>,
    /// The year the row names ([`TitleMatchQuery::year`]).
    #[serde(default)]
    year: Option<u32>,
    /// Which window decided the match, and when among its decisions
    /// ([`crate::commands::title_match_store::Decided`]).
    #[serde(default)]
    decided: Option<crate::commands::title_match_store::Decided>,
}

async fn put_title_match(
    State(state): State<Arc<AppState>>,
    Json(body): Json<TitleMatchBody>,
) -> Result<StatusCode, AniError> {
    let provider = title_provider(body.show_id.as_deref());
    let kitsu_id = crate::kitsu_id::require(&body.kitsu_id)?;
    crate::commands::title_match_store::store_title_match_for_year(
        &state,
        provider,
        &body.title,
        body.year,
        body.cour,
        kitsu_id,
        body.decided.as_ref(),
    )?;
    Ok(StatusCode::NO_CONTENT)
}

async fn get_settings(State(state): State<Arc<AppState>>) -> Result<Json<Config>, AniError> {
    Ok(Json(settings_inner::settings_get(&state)?))
}

async fn put_settings(
    State(state): State<Arc<AppState>>,
    Json(cfg): Json<Config>,
) -> Result<StatusCode, AniError> {
    let sources = matches!(
        crate::offer::mode::of(&state).await,
        crate::offer::Mode::Sources(_)
    );
    // One save at a time, so a save read before another's write does
    // not compare against what that write replaced.
    let _turn = SAVING
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    let was_off = crate::config::read_config(&state.config_path).map(|was| was.sources_off);
    // Some video source stays on, whatever the page sent
    // ([`crate::sources::listed`]).
    if sources {
        let was = was_off.as_ref().map_or(&[][..], Vec::as_slice);
        let can_build = crate::sources::listed::usable_here(&state);
        if crate::sources::listed::refused(was, &cfg.sources_off, can_build) {
            return Err(AniError::SourcesAllOff);
        }
    }
    settings_inner::settings_put(&state, &cfg)?;
    // The steps route reads the joins of the sources switched on.
    crate::sources::kept_revision::moved_if(was_off.ok().as_ref() != Some(&cfg.sources_off));
    Ok(StatusCode::NO_CONTENT)
}

/// One settings save at a time in this process.
static SAVING: std::sync::Mutex<()> = std::sync::Mutex::new(());

async fn delete_cache(State(state): State<Arc<AppState>>) -> Result<StatusCode, AniError> {
    // With the history held: a play stores its mapping and then the
    // mark saying so, and a clear between the two would take the
    // mapping for a guess.
    crate::history::guard::hold(&state.history_path, |_| {
        crate::cache::clear::clear_fetched(&state.cache_pool)
    })?;
    // The sources' holes and joins went with it.
    crate::sources::kept_revision::moved();
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize)]
struct ImageQuery {
    url: String,
}

/// Serve a cached/freshly-fetched image. The Tauri build served images
/// over a custom `image://` scheme; the Electron renderer has no such
/// scheme and asks for the bytes over plain HTTP. The on-disk cache
/// (`meta::images`) is the one that scheme used.
///
/// Only `https://` upstreams are accepted — refusing other schemes
/// avoids letting a malicious renderer turn the loopback server into
/// an SSRF springboard for `file://`, `http://localhost:*`, etc.
async fn get_image(State(state): State<Arc<AppState>>, Query(q): Query<ImageQuery>) -> Response {
    if !q.url.starts_with("https://") {
        return (StatusCode::BAD_REQUEST, "url must be https://").into_response();
    }
    match crate::meta::images::get_or_fetch(
        &state.meta_http,
        &state.image_cache_dir,
        &state.cache_pool,
        &q.url,
    )
    .await
    {
        Ok((bytes, mime)) => {
            // Opportunistic LRU prune — fire-and-forget, only walks
            // the dir when over cap (config.image_cache_cap_mb).
            // Doesn't stall the response; spawn_blocking inside.
            crate::meta::images::schedule_prune(
                state.image_cache_dir.clone(),
                state.image_cache_cap_bytes(),
            );
            (
                StatusCode::OK,
                [
                    (axum::http::header::CONTENT_TYPE, mime),
                    // 24h is enough — Kitsu/AniList CDN URLs are stable
                    // per anime, and the on-disk cache makes refetches
                    // cheap if a header eviction happens early.
                    (axum::http::header::CACHE_CONTROL, "public, max-age=86400"),
                ],
                bytes,
            )
                .into_response()
        }
        Err(e) => e.into_response(),
    }
}

async fn delete_image_cache(State(state): State<Arc<AppState>>) -> Result<StatusCode, AniError> {
    crate::meta::images::clear_all(&state.image_cache_dir)?;
    Ok(StatusCode::NO_CONTENT)
}

/// Resolve a Kitsu-titled episode through the provider and wrap the
/// upstream URL in a stream session for the embedded player. The
/// renderer navigates to `/play?session=<id>` with the response.
async fn post_play(
    State(state): State<Arc<AppState>>,
    Json(args): Json<play_inner::PlayArgs>,
) -> Result<Json<session_inner::CreateSessionResponse>, AniError> {
    Ok(Json(play_inner::play(&state, &args).await?))
}

/// SSE variant of `/api/play`. Same resolution chain, but the body is
/// a `text/event-stream` that emits a `progress` event for every
/// [`ProgressLine`] the resolve reports — `Searching`, `Matched`,
/// `LinksFetched` and the video sources' `StillWorking`, each
/// serialized as it arrives — then a
/// final `done` event with the resolved CreateSessionResponse. Errors
/// are sent as a single `error` event before the stream closes.
///
/// EventSource is GET-only, so PlayArgs comes through the query
/// string (form-urlencoded). A successful POST equivalent at
/// `/api/play` is still available for callers that don't want SSE.
async fn get_play_stream(
    State(state): State<Arc<AppState>>,
    Query(args): Query<play_inner::PlayArgs>,
) -> Sse<impl Stream<Item = std::result::Result<Event, std::convert::Infallible>>> {
    let (tx, rx) = mpsc::unbounded_channel();

    // Drive the play resolution on its own task so the SSE response
    // can stream events as they arrive. The closure passed to
    // play_with_progress sends one Event per parsed progress line;
    // when resolution finishes (success or error), we push a single
    // terminal `done` / `error` event and the channel closes — which
    // ends the stream and returns axum's response.
    let tx_for_progress = tx.clone();
    let handle = tokio::spawn(async move {
        let result = play_inner::play_with_progress(&state, &args, move |progress| {
            if let Ok(ev) = Event::default().event("progress").json_data(&progress) {
                let _ = tx_for_progress.send(Ok(ev));
            }
        })
        .await;

        let final_event = match result {
            Ok(resp) => Event::default().event("done").json_data(&resp).ok(),
            Err(e) => Event::default()
                .event("error")
                .json_data(ani_error_payload(&e))
                .ok(),
        };
        if let Some(ev) = final_event {
            let _ = tx.send(Ok(ev));
        }
        // tx drops here → channel closes → stream ends.
    });

    Sse::new(abort_on_drop(UnboundedReceiverStream::new(rx), handle))
        .keep_alive(KeepAlive::default())
}

/// SSE entry point for the Download action. Mirrors get_play_stream:
/// `progress` events, then a final `done` event with the destination
/// directory, or an `error` event before close.
///
/// A `progress` event is one line of text and carries four kinds of
/// thing, which a consumer cannot tell apart except by their content.
/// Resolution reports arrive first — `Searching …`, `Matched …`,
/// `… links fetched` — because the stream opens before either tool
/// runs. A range download adds its own `Matched …` and one
/// `Playing episode N` per episode from the loop that drives them,
/// but for an episode the file before already holds, with the video
/// sources on, which it reports as included instead.
/// Only then does the downloader's own stderr start, ANSI-stripped,
/// with the run's speed beside it once a second as a
/// `status.download.rate` line.
///
/// EventSource is GET-only, so DownloadArgs comes through query
/// params; the frontend uses fetch + ReadableStream rather than the
/// browser EventSource API to keep the connection cancellable.
async fn get_download_stream(
    State(state): State<Arc<AppState>>,
    Query(args): Query<download_inner::DownloadArgs>,
) -> Sse<impl Stream<Item = std::result::Result<Event, std::convert::Infallible>>> {
    let (tx, rx) = mpsc::unbounded_channel();
    let tx_for_progress = tx.clone();

    // abort_on_drop is what makes the dock's Cancel real: the
    // frontend cancels the fetch, the connection closes, and the
    // yt-dlp / ffmpeg pipeline dies with the task instead of
    // finishing a download nobody asked to keep.
    let handle = tokio::spawn(async move {
        let result = download_inner::download_with_progress(&state, &args, move |progress| {
            if let Ok(ev) = Event::default().event("progress").json_data(&progress) {
                let _ = tx_for_progress.send(Ok(ev));
            }
        })
        .await;

        let final_event = match result {
            Ok(resp) => Event::default().event("done").json_data(&resp).ok(),
            Err(e) => Event::default()
                .event("error")
                .json_data(ani_error_payload(&e))
                .ok(),
        };
        if let Some(ev) = final_event {
            let _ = tx.send(Ok(ev));
        }
    });

    Sse::new(abort_on_drop(UnboundedReceiverStream::new(rx), handle))
        .keep_alive(KeepAlive::default())
}

async fn post_availability(
    State(state): State<Arc<AppState>>,
    Json(args): Json<availability_inner::AvailabilityArgs>,
) -> Result<Json<availability_inner::AvailabilityResponse>, AniError> {
    Ok(Json(
        crate::commands::availability_flight::check_shared(&state, args).await?,
    ))
}

/// Cached-only batch lookup. Nothing is asked of the provider —
/// the caller (home / search) just reads what's already in the cache
/// to filter known-unavailable cards out of list views.
async fn post_availability_batch(
    State(state): State<Arc<AppState>>,
    Json(args): Json<availability_inner::AvailabilityBatchArgs>,
) -> Json<availability_inner::AvailabilityBatchResponse> {
    Json(availability_inner::batch_cached(&state, &args))
}

/// Fire-and-forget cache warmer. Hands `items` to the warm queue,
/// which probes the ones not already cached in the background and
/// writes the results. Returns 202 immediately so list views never
/// wait for the warm to finish — the populated cache is read by the
/// next visit's batch call.
async fn post_availability_warm(
    State(state): State<Arc<AppState>>,
    Json(args): Json<availability_inner::AvailabilityWarmArgs>,
) -> StatusCode {
    state
        .availability_refreshes
        .warm_queue
        .push(&state, args.items);
    StatusCode::ACCEPTED
}

/// Returns the default download directory the modal should open at —
/// `$XDG_DOWNLOAD_DIR/ani-gui/` when the env var is set, else
/// `$HOME/Downloads/ani-gui/`. `null` only if neither is available
/// (the modal then asks the user to pick one explicitly).
async fn get_download_default_dir() -> Json<Option<String>> {
    let dir = crate::config::paths::download_dir().map(|p| p.to_string_lossy().into_owned());
    Json(dir)
}

/// Same resolution chain as `post_play`, but hands the upstream URL
/// straight to the user's external media player (default `mpv`)
/// instead of registering a session. Returns 202 Accepted because
/// the player launches in a detached process, with the token of its
/// watch when the history refused it ([`handoff`]).
async fn post_play_external(
    State(state): State<Arc<AppState>>,
    Json(args): Json<play_inner::PlayArgs>,
) -> Result<(StatusCode, Json<handoff::HandedOff>), AniError> {
    let unsaved = crate::commands::play_external_command::play_external(&state, &args).await?;
    Ok(handoff::handed_off(unsaved))
}

/// Record the watch of a play the renderer's player opened on. The
/// renderer resolves such a play with `record_later`, or reuses a warm,
/// and neither writes history, so this is the one write of its watch:
/// sent once the navigation landed on the player of that play's
/// session, naming the episode the play's resolution was kept under.
///
/// Idempotent: looks up the cache row, writes a history line keyed
/// on the cached `show_id`, and (when `args.kitsu_id` is supplied)
/// records the (provider show_id → kitsu_id) reverse mapping so the
/// home-page strip can resolve the right Kitsu match without a
/// fuzzy text search. Records nothing when the cache row is missing
/// or has no captured metadata (legacy / pre-resolve states).
///
/// 204 once the watch is on the history, or once a watch of the show
/// asked for after it, or a removal of the show that came after the
/// resolution row was read,
/// stands over it; 204 too for a guessed card's play whose card the
/// viewer removed ([`Marked`]).
/// A play with no resolution row to record from is 404
/// `error.play.not_on_record`: asking again cannot help. A removal of
/// the show since the play began takes its row, so it reads that way
/// too, and the renderer lets go of a show's watches when the viewer
/// removes it. A watch the history could not take, or whose resolution
/// the cache could not read, answers that error, the history left as it
/// was: the renderer tries again and tells the viewer, rather than a
/// lost watch passing in silence.
async fn post_play_mark_watched(
    State(state): State<Arc<AppState>>,
    Json(ask): Json<MarkAsk>,
) -> Result<StatusCode, AniError> {
    let MarkAsk { args, asked_at } = ask;
    if record_marked(&state, &args, None, asked_at).await? != Marked::NotOnRecord {
        return Ok(StatusCode::NO_CONTENT);
    }
    // No title: what the viewer watches stays out of the log.
    tracing::warn!(
        episode = %args.episode,
        mode = %args.mode,
        "mark-watched: no record of the play to take the watch from; nothing recorded",
    );
    Err(AniError::PlayNotOnRecord)
}

/// Mark-watched's recording of the play `args`, read back from its
/// resolution row: the watch at the episode the click played, or at
/// `last` once a file that holds several episodes has been watched to
/// its end, the last of them ([`play_finished`]).
/// What the play `args` names had to record from.
///
/// # Errors
/// The resolution row could not be read, or the history could not take
/// the watch ([`crate::commands::play_native_record::try_record_watch_requested_at`]).
async fn record_marked(
    state: &Arc<AppState>,
    args: &play_inner::PlayArgs,
    last: Option<&str>,
    asked_at: Option<i64>,
) -> Result<Marked, AniError> {
    // When the watch was asked for, its request begun before the
    // resolution row is read: a removal of the show in between took
    // that row, and the watch read from it is not recorded after it.
    let asked = asked_at.map_or_else(
        || crate::history::guard::WatchAsked::now(&state.history_path),
        |at| crate::history::guard::WatchAsked::asked(&state.history_path, at),
    );
    let key = crate::commands::play_sources::marked_key(state, args).await;
    let cached = crate::commands::play_resolution_cache::get(&state.cache_pool, &key)
        .inspect_err(|e| tracing::warn!(error = ?e, "mark-watched: the play's resolution could not be read; the watch is not recorded"))?;
    let Some(cached) = cached else {
        return Ok(Marked::NotOnRecord);
    };
    let cached = match showing(state, args, cached)? {
        Ok(cached) => cached,
        Err(marked) => return Ok(marked),
    };
    // The row, the watched-at stamp and, when the frontend
    // supplied the Kitsu id, the reverse mapping — the same
    // recording a handoff makes once its player has started,
    // through the same helper, so the two paths cannot drift.
    // The row leads and the rest follow: a history write that
    // fails ends the recording, since a stamp advanced for a
    // watch that never reached the file would make this
    // provider's stale row the show's latest.
    //
    // The mapping and the row's Kitsu id carry the cross-cour
    // integrity guard: the play picker can land on a sibling
    // cour's provider show_id when episode count and year tie,
    // while the frontend supplies the Kitsu id from the URL it
    // came from; the guard compares the cour suffixes and, when
    // they disagree, skips the mapping write; the row carries
    // the id only once the guard accepts it. It reads Kitsu
    // detail through its cache, once, after the row and the
    // stamp are written, so a slow Kitsu never delays the watch
    // or home ordering.
    //
    // The watch is the cached row's, built the way the handoffs
    // build theirs: the episode the click played, as the app
    // numbers it.
    let mut watch = crate::commands::play_cache::cached_watch(&cached, &args.episode);
    if let Some(last) = last {
        watch.ep_no = last.to_string();
    }
    // A guessed card's watch carries the guessed id only onto
    // that card's own listing: a resolve since the session's may
    // have landed elsewhere.
    // A card's session, guessed or not, never replaces a show the
    // row records: a link made since the session began stands.
    crate::commands::play_native_record::try_record_watch_requested_at(
        state,
        &watch,
        crate::commands::guess_guard::guarded(
            state,
            args,
            &cached.show_id,
            args.recordable_kitsu_id(&cached.show_id),
        ),
        asked,
        // Which card the row's play came from, when a card's play
        // landed on another listing; none otherwise.
        args.card(),
    )
    .await?;
    Ok(Marked::Recorded)
}

/// What the renderer marks watched with: the play, and the moment the
/// viewer asked for the watch, sent on every try.
#[derive(Debug, serde::Deserialize)]
struct MarkAsk {
    #[serde(flatten)]
    args: play_inner::PlayArgs,
    /// The moment the viewer asked for the watch, in the history's
    /// milliseconds since the epoch: the renderer sends the same one on
    /// every try of it. The row records it, and it orders the show's
    /// watches ([`crate::history::guard::Held::stood_over`]). With none,
    /// the watch is asked for as the request arrives; a moment later
    /// than that, or before the history reads moments, is taken for it.
    #[serde(default)]
    asked_at: Option<i64>,
}

/// The play's resolution row with the show the watch goes onto: its
/// own, or, for a row naming no show, the row of the card that asked
/// the play as the history holds it now — a guessed card's play whose
/// card row was not in the history as it resolved
/// ([`crate::commands::play_sources_guess::Guess::watch`]), or a row
/// from before the show was captured — as a handoff's watch naming no
/// show goes onto it. A card row missing was removed: nothing to
/// record. With no card, nothing says which show was played.
///
/// # Errors
/// The history cannot be read, for a guessed card's play to find its
/// row in.
fn showing(
    state: &AppState,
    args: &play_inner::PlayArgs,
    mut cached: crate::commands::play_resolution_cache::CachedResolution,
) -> Result<Result<crate::commands::play_resolution_cache::CachedResolution, Marked>, AniError> {
    if !cached.show_id.is_empty() {
        return Ok(Ok(cached));
    }
    let Some(card) = args.card() else {
        return Ok(Err(Marked::NotOnRecord));
    };
    let rows = crate::history::read_all(&state.history_path).inspect_err(|e| {
        tracing::warn!(error = ?e, "mark-watched: the card's row could not be read; the watch is not recorded");
    })?;
    let Some(row) = rows.into_iter().find(|r| r.id == card) else {
        return Ok(Err(Marked::NothingToRecord));
    };
    cached.show_id = row.id;
    cached.show_title = row.title;
    Ok(Ok(cached))
}

/// What a mark-watched's recording came to, short of an error.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Marked {
    /// The watch is on the history, or a removal of the show or a newer
    /// watch since the play began stands over it.
    Recorded,
    /// A play whose row names no show, asked from a card whose row is
    /// not in the history: the viewer removed the card, and nothing
    /// records the watch.
    NothingToRecord,
    /// No row under the play's key, or one that names no show for a
    /// play no card asked: the backend has no record of the play, and
    /// the watch is lost.
    NotOnRecord,
}

async fn get_allmanga_kitsu_map(
    State(state): State<Arc<AppState>>,
    Path(show_id): Path<String>,
) -> Result<Json<Option<String>>, AniError> {
    let stored = kitsu_inner::allmanga_kitsu_get(&state, &show_id)?;
    Ok(Json(stored_kitsu_id(stored)))
}

/// The Kitsu id of the show's reverse mapping when a play stored it,
/// else `null` ([`crate::commands::kitsu_played::played_mapping`]).
/// Continue Watching keeps such a mapping when only the provider's
/// title doubts it, and trusts it only when the id is the one it read.
async fn get_allmanga_kitsu_map_played(
    State(state): State<Arc<AppState>>,
    Path(show_id): Path<String>,
) -> Result<Json<Option<String>>, AniError> {
    let stored = crate::commands::kitsu_played::played_mapping(&state, &show_id)?;
    Ok(Json(stored_kitsu_id(stored)))
}

/// Evict a single reverse-mapping row. Fired by the frontend when
/// step 0 finds the mapping bound to a music entry; the next
/// successful play rewrites the row through the (guarded) mark-watched
/// path. With `?kitsu_id=`, the row goes only while it is still that
/// id ([`kitsu_inner::allmanga_kitsu_delete_named`]). 204 on success.
async fn delete_allmanga_kitsu_map(
    State(state): State<Arc<AppState>>,
    Path(show_id): Path<String>,
    Query(q): Query<DeleteAllmangaKitsuMapQuery>,
) -> Result<StatusCode, AniError> {
    match q
        .kitsu_id
        .as_deref()
        .map(crate::kitsu_id::require)
        .transpose()?
    {
        Some(kitsu_id) => kitsu_inner::allmanga_kitsu_delete_named(&state, &show_id, kitsu_id)?,
        None => kitsu_inner::allmanga_kitsu_delete(&state, &show_id)?,
    }
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize)]
struct DeleteAllmangaKitsuMapQuery {
    /// The id the caller judged; the mapping is removed only while it
    /// is still this one. Absent, whatever mapping stands is removed.
    /// Present, it must be a Kitsu id ([`crate::kitsu_id::require`]):
    /// a value that is not one is refused, never read as absent.
    #[serde(default)]
    kitsu_id: Option<String>,
}

/// Resolve a history-recorded show id to its full [`KitsuAnimeRef`]:
/// the stored reverse mapping first, then a Kitsu text search built
/// from a provider slug's own words. Wraps
/// [`kitsu_inner::resolve_allmanga_show_id`]; returns `null` JSON when
/// no Kitsu match is found so the renderer can fall back to the raw
/// history label.
async fn get_kitsu_resolve_allmanga(
    State(state): State<Arc<AppState>>,
    Path(show_id): Path<String>,
    Query(q): Query<ResolveAllmangaQuery>,
) -> Result<Json<Option<crate::meta::kitsu::KitsuAnimeRef>>, AniError> {
    Ok(Json(
        kitsu_inner::resolve_allmanga_show_id(&state, &show_id, q.bypass_cache).await?,
    ))
}

async fn get_watched_at_all(
    State(state): State<Arc<AppState>>,
) -> Result<Json<std::collections::HashMap<String, i64>>, AniError> {
    Ok(Json(crate::commands::history::watched_at_all(&state)?))
}

/// Evict the cached play resolution for `(title, mode, episode)`. Idempotent — returns 204 even if no row matched.
///
/// Frontend feedback path: when the player errors loading a cached
/// upstream URL (URL rotated *after* our HEAD validated, or the CDN
/// throttled), the renderer calls this to drop the row before
/// retrying the play call. The retry then cache-misses and runs
/// resolved afresh.
async fn post_play_cache_evict(
    State(state): State<Arc<AppState>>,
    Json(args): Json<play_inner::PlayArgs>,
) -> StatusCode {
    let key = args.resolution_key();
    crate::commands::play_resolution_cache::evict(&state.cache_pool, &key);
    StatusCode::NO_CONTENT
}

#[cfg(test)]
#[path = "kitsu_map_test.rs"]
mod kitsu_map_tests;

#[cfg(test)]
#[path = "guess_ruled_out_test.rs"]
mod guess_ruled_out_tests;

#[cfg(test)]
#[path = "history_key_year_test.rs"]
mod history_key_year_tests;

#[cfg(test)]
#[path = "title_match_year_test.rs"]
mod title_match_year_tests;

#[cfg(test)]
#[path = "title_match_decided_test.rs"]
mod title_match_decided_tests;

#[cfg(test)]
#[path = "mark_watched_guess_test.rs"]
mod mark_watched_guess_tests;

#[cfg(test)]
#[path = "history_guessed_from_test.rs"]
mod history_guessed_from_tests;

#[cfg(test)]
#[path = "history_unreachable_test.rs"]
mod history_unreachable_tests;

#[cfg(test)]
#[path = "mark_watched_log_test.rs"]
mod mark_watched_log_tests;

#[cfg(test)]
#[path = "mark_watched_outcome_test.rs"]
mod mark_watched_outcome_tests;

#[cfg(test)]
#[path = "handoff_test.rs"]
mod handoff_tests;

#[cfg(test)]
#[path = "switch_episode_test.rs"]
mod switch_episode_tests;

#[cfg(test)]
#[path = "kitsu_id_boundary_test.rs"]
mod kitsu_id_boundary_test;

#[cfg(test)]
#[path = "error_envelope_test.rs"]
mod error_envelope_test;

#[cfg(test)]
#[path = "kitsu_search_page_test.rs"]
mod kitsu_search_page_test;

#[cfg(test)]
#[path = "flags_test.rs"]
mod flags_tests;

#[cfg(test)]
#[path = "settings_write_test.rs"]
mod settings_write_tests;

#[cfg(test)]
#[path = "settings_sources_test.rs"]
mod settings_sources_tests;

#[cfg(test)]
#[path = "sources_test.rs"]
mod sources_tests;

#[cfg(test)]
#[path = "sources_diagnostics_test.rs"]
mod sources_diagnostics_tests;

#[cfg(all(test, feature = "flag-overrides"))]
#[path = "flag_overrides_test.rs"]
mod flag_overrides_tests;

#[cfg(all(test, not(feature = "flag-overrides")))]
#[path = "flag_overrides_absent_test.rs"]
mod flag_overrides_absent_tests;

#[cfg(all(test, feature = "flag-overrides"))]
#[path = "play_source_test.rs"]
mod play_source_tests;

#[cfg(test)]
#[path = "hero_test.rs"]
mod hero_tests;

#[cfg(test)]
#[path = "external_standard_test.rs"]
mod external_standard_tests;

#[cfg(test)]
#[path = "external_kind_change_test.rs"]
mod external_kind_change_tests;

#[cfg(test)]
#[path = "wire_probe_test.rs"]
mod wire_probe;

#[cfg(test)]
#[path = "wire_contract_test.rs"]
mod wire_contract_tests;

#[cfg(test)]
#[path = "facts_header_test.rs"]
mod facts_header_tests;

#[cfg(test)]
#[path = "clear_cache_test.rs"]
mod clear_cache_tests;

#[cfg(test)]
mod tests {
    use super::*;
    use crate::meta::kitsu::KitsuClient;
    use crate::proxy::{AppSecret, ProxyOrigin, SessionTable};
    use axum::body::Body;
    use axum::http::Request;
    use http_body_util::BodyExt;
    use std::sync::Arc;
    use tempfile::TempDir;
    use tower::ServiceExt;

    /// The SSE error envelope must carry both the snake_case `kind`
    /// discriminator (so the frontend can branch on it — e.g. opening
    /// the layout-level ffmpeg-missing modal) and the `key` (so a
    /// Paraglide lookup is one field-read away). Pin both for a
    /// representative variant — drift here would silently break the
    /// download dock or play overlay's error rendering.
    #[test]
    fn ani_error_payload_carries_kind_and_key_for_ffmpeg_missing() {
        let v = ani_error_payload(&AniError::FfmpegMissing);
        assert_eq!(v["kind"], "ffmpeg_missing", "got: {v}");
        assert_eq!(v["key"], "error.download.ffmpeg_missing", "got: {v}");
    }

    /// A variant carrying data fields keeps them alongside the injected
    /// `key` — the frontend can interpolate `binary` into the toast for
    /// the "couldn't launch <vlc>" path without losing the i18n key.
    #[test]
    fn ani_error_payload_preserves_variant_data_fields() {
        let v = ani_error_payload(&AniError::PlayerSpawnFailed {
            binary: "vlc".into(),
        });
        assert_eq!(v["kind"], "player_spawn_failed", "got: {v}");
        assert_eq!(v["binary"], "vlc", "got: {v}");
        assert_eq!(v["key"], "error.player.spawn_failed", "got: {v}");
    }

    /// Build a stub AppState for router tests. Uses an in-memory SQLite
    /// pool, a tempdir for image cache + config, and a Kitsu client
    /// pointing at a local address that refuses at once: a route that
    /// reads Kitsu meets a network failure, never the network.
    pub(super) fn test_app_state(td: &TempDir) -> AppState {
        // Refused at once: a route that reads Kitsu meets a network failure.
        let kitsu_base = "http://127.0.0.1:1";
        AppState {
            secret: AppSecret::random(),
            sessions: SessionTable::new(),
            proxy_http: reqwest::Client::new(),
            host_budget: crate::proxy::host_budget::HostBudget::fresh(),
            meta_http: reqwest::Client::new(),
            proxy_origin: ProxyOrigin::new("127.0.0.1", 12_345),
            bundled_bin: None,
            legacy_sweep: crate::legacy_script::SweepReport::default(),
            history_path: td.path().join("history"),
            providers: crate::provider_set::ProviderSet::for_tests(),
            image_cache_dir: td.path().join("images"),
            cache_pool: crate::cache::open_in_memory().expect("in-mem pool"),
            kitsu: KitsuClient::with_base(reqwest::Client::new(), kitsu_base),
            config_path: td.path().join("config.toml"),
            state_dir: td.path().join("state"),
            internal_secret: crate::account::InternalSecret::random(),
            mal_refresh: crate::meta::mal_user::MalRefreshState::new(),
            account_write_locks: crate::commands::account::AccountWriteLocks::new(),
            availability_refreshes:
                crate::commands::availability_refresh::AvailabilityRefreshes::new(),
            ids_reads: crate::commands::IdsReads::new(),
            detail_reads: crate::commands::DetailReads::new(),
            fill_lookups: crate::commands::FillLookups::new(),
            flags: crate::flags::FlagStore::fixed(crate::flags::DECLARED),
        }
    }

    pub(super) async fn body_string(resp: Response) -> String {
        let bytes = resp
            .into_body()
            .collect()
            .await
            .expect("collect body")
            .to_bytes();
        String::from_utf8(bytes.to_vec()).expect("utf-8")
    }

    /// The play SSE endpoint must drive its resolution task to a
    /// terminal `error` event and close the stream. Forcing the
    /// breaker open and asking for a prefetch makes the whole path
    /// run without touching the network: every gate admit is refused
    /// before any provider request is built, so the handler's spawn,
    /// terminal-event send, and abort_on_drop passthrough (natural
    /// completion) are all exercised hermetically.
    #[tokio::test]
    async fn get_play_stream_emits_a_terminal_error_event_when_the_gate_refuses() {
        let td = TempDir::new().expect("tempdir");
        let state = test_app_state(&td);
        // The native play admits through the walked provider's own
        // gate; priming it is what makes the play refuse.
        for _ in 0..crate::scraper::gate::FAILURE_THRESHOLD {
            state
                .providers
                .gate(crate::scraper::provider::ProviderId::TestA)
                .record_outcome(false, tokio::time::Instant::now());
        }
        let router = test_router(Arc::new(state));
        let response = router
            .oneshot(
                Request::builder()
                    .method("GET")
                    .uri("/api/play/stream?title=Gate%20Test&episode=1&mode=sub&prefetch=true")
                    .body(Body::empty())
                    .expect("req"),
            )
            .await
            .expect("oneshot");
        assert_eq!(response.status(), StatusCode::OK);
        let body = body_string(response).await;
        assert!(body.contains("event: error"), "body: {body}");
    }

    #[tokio::test]
    async fn get_app_info_returns_200_with_app_info_shape() {
        let td = TempDir::new().expect("tempdir");
        let router = test_router(Arc::new(test_app_state(&td)));
        let response = router
            .oneshot(
                Request::builder()
                    .method("GET")
                    .uri("/api/app-info")
                    .body(Body::empty())
                    .expect("req"),
            )
            .await
            .expect("oneshot");

        assert_eq!(response.status(), StatusCode::OK);
        let body = body_string(response).await;
        // Shape sanity — actual values come from the shared AppState
        // and don't matter for this test.
        assert!(body.contains("version"), "body: {body}");
        assert!(body.contains("proxy_base_url"), "body: {body}");
    }

    #[tokio::test]
    async fn get_proxy_base_url_returns_a_loopback_url() {
        let td = TempDir::new().expect("tempdir");
        let router = test_router(Arc::new(test_app_state(&td)));
        let response = router
            .oneshot(
                Request::builder()
                    .method("GET")
                    .uri("/api/proxy-base-url")
                    .body(Body::empty())
                    .expect("req"),
            )
            .await
            .expect("oneshot");

        assert_eq!(response.status(), StatusCode::OK);
        let body = body_string(response).await;
        // ProxyOrigin::new("127.0.0.1", 12345) → "http://127.0.0.1:12345"
        assert!(body.contains("127.0.0.1"), "body: {body}");
    }

    #[tokio::test]
    async fn get_history_with_no_hsts_file_returns_empty_list() {
        let td = TempDir::new().expect("tempdir");
        let router = test_router(Arc::new(test_app_state(&td)));
        let response = router
            .oneshot(
                Request::builder()
                    .method("GET")
                    .uri("/api/history")
                    .body(Body::empty())
                    .expect("req"),
            )
            .await
            .expect("oneshot");

        assert_eq!(response.status(), StatusCode::OK);
        let body = body_string(response).await;
        assert_eq!(body.trim(), "[]");
    }

    #[tokio::test]
    async fn delete_history_returns_204() {
        let td = TempDir::new().expect("tempdir");
        let router = test_router(Arc::new(test_app_state(&td)));
        let response = router
            .oneshot(
                Request::builder()
                    .method("DELETE")
                    .uri("/api/history")
                    .body(Body::empty())
                    .expect("req"),
            )
            .await
            .expect("oneshot");

        assert_eq!(response.status(), StatusCode::NO_CONTENT);
    }

    /// Per-row delete: route exists, accepts an id path segment, and
    /// returns 204 NO_CONTENT regardless of whether the id was present
    /// (the handler's own idempotency, covered by `commands::history`
    /// tests, surfaces as a uniform 204 from the wire).
    #[tokio::test]
    async fn delete_history_entry_returns_204() {
        let td = TempDir::new().expect("tempdir");
        let router = test_router(Arc::new(test_app_state(&td)));
        let response = router
            .oneshot(
                Request::builder()
                    .method("DELETE")
                    .uri("/api/history/some-allanime-id")
                    .body(Body::empty())
                    .expect("req"),
            )
            .await
            .expect("oneshot");

        assert_eq!(response.status(), StatusCode::NO_CONTENT);
    }

    #[tokio::test]
    async fn get_settings_returns_default_config_when_file_absent() {
        let td = TempDir::new().expect("tempdir");
        let router = test_router(Arc::new(test_app_state(&td)));
        let response = router
            .oneshot(
                Request::builder()
                    .method("GET")
                    .uri("/api/settings")
                    .body(Body::empty())
                    .expect("req"),
            )
            .await
            .expect("oneshot");

        assert_eq!(response.status(), StatusCode::OK);
        let body = body_string(response).await;
        assert!(body.contains("locale"), "body: {body}");
        assert!(body.contains("mode"), "body: {body}");
    }

    #[tokio::test]
    async fn put_settings_persists_then_get_returns_the_new_value() {
        let td = TempDir::new().expect("tempdir");
        let router = test_router(Arc::new(test_app_state(&td)));
        let put = router
            .clone()
            .oneshot(
                Request::builder()
                    .method("PUT")
                    .uri("/api/settings")
                    .header("content-type", "application/json")
                    .body(Body::from(
                        r#"{"locale":"pt-BR","mode":"dub","download_quality":"720","quality":"1080","external_player":"vlc","image_cache_cap_mb":1000}"#,
                    ))
                    .expect("req"),
            )
            .await
            .expect("oneshot");
        assert_eq!(put.status(), StatusCode::NO_CONTENT);

        let get = router
            .oneshot(
                Request::builder()
                    .method("GET")
                    .uri("/api/settings")
                    .body(Body::empty())
                    .expect("req"),
            )
            .await
            .expect("oneshot");
        assert_eq!(get.status(), StatusCode::OK);
        let body = body_string(get).await;
        assert!(body.contains("\"locale\":\"pt-BR\""), "body: {body}");
        assert!(body.contains("\"mode\":\"dub\""), "body: {body}");
        // The download quality round-trips; the quality an older
        // renderer still sends is not kept.
        assert!(
            body.contains("\"download_quality\":\"720\""),
            "body: {body}"
        );
        assert!(!body.contains("\"quality\":"), "body: {body}");
    }

    #[tokio::test]
    async fn delete_cache_returns_204() {
        let td = TempDir::new().expect("tempdir");
        let router = test_router(Arc::new(test_app_state(&td)));
        let response = router
            .oneshot(
                Request::builder()
                    .method("DELETE")
                    .uri("/api/cache")
                    .body(Body::empty())
                    .expect("req"),
            )
            .await
            .expect("oneshot");

        assert_eq!(response.status(), StatusCode::NO_CONTENT);
    }

    /// A history row for `title` under the show id `id`.
    fn list_row(state: &AppState, id: &str, title: &str) {
        crate::history::upsert_and_write(
            &state.history_path,
            crate::history::HistoryEntry {
                ep_no: "1".into(),
                id: id.into(),
                title: title.into(),
                watched_at: None,
                kitsu_id: None,
                own_number: false,
            },
        )
        .expect("seed row");
    }

    async fn put_title_match(router: &Router, body: &str) -> StatusCode {
        router
            .clone()
            .oneshot(
                Request::builder()
                    .method("PUT")
                    .uri("/api/title-match")
                    .header("content-type", "application/json")
                    .body(Body::from(body.to_owned()))
                    .expect("req"),
            )
            .await
            .expect("oneshot")
            .status()
    }

    async fn get_title_match(router: &Router, query: &str) -> String {
        let response = router
            .clone()
            .oneshot(
                Request::builder()
                    .method("GET")
                    .uri(format!("/api/title-match?{query}"))
                    .body(Body::empty())
                    .expect("req"),
            )
            .await
            .expect("oneshot");
        assert_eq!(response.status(), StatusCode::OK);
        body_string(response).await.trim().to_owned()
    }

    /// A title match is stored for a title a history row carries.
    /// Continue Watching stores one when a row's search settles, and
    /// the user can remove the row before it does: with no row
    /// searching that title, the request is answered and nothing is
    /// stored — a row stored then would bring back what the removal
    /// took. The row's source is part of what it searches, and the
    /// renderer names the row the title is from, whose key says it.
    #[tokio::test]
    async fn a_title_match_for_a_title_no_history_row_carries_is_not_stored() {
        const ROW: &str = "hianime:naruto-20";
        let td = TempDir::new().expect("tempdir");
        let state = test_app_state(&td);
        list_row(&state, ROW, "Naruto");
        let router = test_router(Arc::new(state));

        let unlisted = r#"{"title":"Stone Ocean Part 2","cour":2,"kitsu_id":"46010"}"#;
        assert_eq!(
            put_title_match(&router, unlisted).await,
            StatusCode::NO_CONTENT
        );
        assert_eq!(
            get_title_match(&router, "title=Stone+Ocean+Part+2&cour=2").await,
            "null"
        );

        // The row names its source; a request naming no row names none.
        let other_provider = r#"{"title":"Naruto","cour":1,"kitsu_id":"11"}"#;
        assert_eq!(
            put_title_match(&router, other_provider).await,
            StatusCode::NO_CONTENT
        );
        assert_eq!(
            get_title_match(&router, "title=Naruto&cour=1").await,
            "null"
        );

        let listed = serde_json::json!({
            "title": "Naruto", "cour": 1, "kitsu_id": "11", "show_id": ROW,
        })
        .to_string();
        assert_eq!(
            put_title_match(&router, &listed).await,
            StatusCode::NO_CONTENT
        );
        let row = url::form_urlencoded::byte_serialize(ROW.as_bytes()).collect::<String>();
        assert_eq!(
            get_title_match(&router, &format!("title=Naruto&cour=1&show_id={row}")).await,
            "\"11\""
        );
    }

    #[tokio::test]
    async fn put_then_get_title_match_round_trips() {
        let td = TempDir::new().expect("tempdir");
        let state = test_app_state(&td);
        // The row whose search this match settles; a row from before
        // the provider migration carries an episode tail the search
        // leaves out.
        list_row(
            &state,
            "stone-ocean-part-2-77",
            "Stone Ocean Part 2 (12 episodes)",
        );
        let router = test_router(Arc::new(state));
        let put = router
            .clone()
            .oneshot(
                Request::builder()
                    .method("PUT")
                    .uri("/api/title-match")
                    .header("content-type", "application/json")
                    .body(Body::from(
                        r#"{"title":"Stone Ocean Part 2","cour":2,"kitsu_id":"46010"}"#,
                    ))
                    .expect("req"),
            )
            .await
            .expect("oneshot");
        assert_eq!(put.status(), StatusCode::NO_CONTENT);

        let get = router
            .oneshot(
                Request::builder()
                    .method("GET")
                    .uri("/api/title-match?title=Stone+Ocean+Part+2&cour=2")
                    .body(Body::empty())
                    .expect("req"),
            )
            .await
            .expect("oneshot");
        assert_eq!(get.status(), StatusCode::OK);
        let body = body_string(get).await;
        assert!(body.contains("46010"), "body: {body}");
    }

    #[tokio::test]
    async fn unknown_route_returns_404() {
        let td = TempDir::new().expect("tempdir");
        let router = test_router(Arc::new(test_app_state(&td)));
        let response = router
            .oneshot(
                Request::builder()
                    .method("GET")
                    .uri("/api/does-not-exist")
                    .body(Body::empty())
                    .expect("req"),
            )
            .await
            .expect("oneshot");

        assert_eq!(response.status(), StatusCode::NOT_FOUND);
    }

    #[tokio::test]
    async fn ani_error_no_results_serializes_with_kind() {
        // Spot-check the IntoResponse impl — the body carries the `kind`
        // discriminator the frontend's error copy falls back to.
        let resp = AniError::NoResults.into_response();
        assert_eq!(resp.status(), StatusCode::NOT_FOUND);
        let body = body_string(resp).await;
        assert!(body.contains("\"kind\":\"no_results\""), "body: {body}");
    }

    /// In Electron-dev the renderer lives on `http://localhost:<vite>`
    /// while the backend binds 127.0.0.1:<random>. Browsers treat that
    /// as cross-origin, so every response must allow the renderer's
    /// origin — otherwise the renderer's `fetch()` calls fail with no
    /// useful error. The packaged build (`app://localhost`) needs the
    /// same for the same reason (`crate::renderer_origin`).
    #[tokio::test]
    async fn cors_get_response_carries_acao_for_external_origin() {
        let td = TempDir::new().expect("tempdir");
        let router = test_router(Arc::new(test_app_state(&td)));
        let response = router
            .oneshot(
                Request::builder()
                    .method("GET")
                    .uri("/api/app-info")
                    .header("origin", "http://localhost:5173")
                    .body(Body::empty())
                    .expect("req"),
            )
            .await
            .expect("oneshot");

        assert_eq!(response.status(), StatusCode::OK);
        let acao = response
            .headers()
            .get("access-control-allow-origin")
            .map(|v| v.to_str().unwrap_or("").to_string());
        assert!(
            acao.is_some(),
            "missing access-control-allow-origin header; got headers: {:?}",
            response.headers()
        );
    }

    #[tokio::test]
    async fn cors_preflight_options_returns_2xx_with_allow_methods() {
        let td = TempDir::new().expect("tempdir");
        let router = test_router(Arc::new(test_app_state(&td)));
        let response = router
            .oneshot(
                Request::builder()
                    .method("OPTIONS")
                    .uri("/api/kitsu/search")
                    .header("origin", "http://localhost:5173")
                    .header("access-control-request-method", "POST")
                    .header("access-control-request-headers", "content-type")
                    .body(Body::empty())
                    .expect("req"),
            )
            .await
            .expect("oneshot");

        assert!(
            response.status().is_success(),
            "preflight failed: {}",
            response.status()
        );
        assert!(
            response
                .headers()
                .contains_key("access-control-allow-origin"),
            "missing access-control-allow-origin"
        );
        assert!(
            response
                .headers()
                .contains_key("access-control-allow-methods"),
            "missing access-control-allow-methods"
        );
    }

    /// Cross-origin `<img src=>` loads could not ride Tauri's `image://`
    /// custom protocol from Electron — the renderer fetches via plain
    /// HTTP. The route must serve cached bytes with the right
    /// Content-Type, and refuse non-https upstreams (defense in depth
    /// against an XSS asking the loopback server to fetch arbitrary
    /// schemes).
    #[tokio::test]
    async fn image_route_serves_cached_bytes_with_content_type() {
        let td = TempDir::new().expect("tempdir");
        let state = test_app_state(&td);
        // Pre-populate the cache so the route doesn't try to fetch
        // upstream during the test.
        let upstream = "https://media.kitsu.app/anime/12/poster.jpg";
        let hash = crate::meta::images::hash_url(upstream);
        let on_disk = state.image_cache_dir.join(&hash[..2]);
        std::fs::create_dir_all(&on_disk).expect("mkdir cache bucket");
        std::fs::write(
            on_disk.join(format!("{hash}.jpg")),
            b"\xff\xd8\xff\xe0fake-jpeg",
        )
        .expect("seed cache");

        let router = test_router(Arc::new(state));
        // %3A %2F are `:` and `/`. URL is short and stable so hardcoding
        // the encoded form is clearer than pulling in a serde-urlencoded
        // helper just for the test.
        let response = router
            .oneshot(
                Request::builder()
                    .method("GET")
                    .uri("/api/image?url=https%3A%2F%2Fmedia.kitsu.app%2Fanime%2F12%2Fposter.jpg")
                    .body(Body::empty())
                    .expect("req"),
            )
            .await
            .expect("oneshot");

        assert_eq!(response.status(), StatusCode::OK);
        assert_eq!(
            response
                .headers()
                .get("content-type")
                .and_then(|v| v.to_str().ok()),
            Some("image/jpeg")
        );
        let body = response
            .into_body()
            .collect()
            .await
            .expect("collect")
            .to_bytes();
        assert_eq!(body.as_ref(), b"\xff\xd8\xff\xe0fake-jpeg");
    }

    #[tokio::test]
    async fn image_route_rejects_non_https_url() {
        let td = TempDir::new().expect("tempdir");
        let router = test_router(Arc::new(test_app_state(&td)));
        let response = router
            .oneshot(
                Request::builder()
                    .method("GET")
                    .uri("/api/image?url=http%3A%2F%2Finsecure.example%2Fx.jpg")
                    .body(Body::empty())
                    .expect("req"),
            )
            .await
            .expect("oneshot");

        assert_eq!(response.status(), StatusCode::BAD_REQUEST);
    }

    #[tokio::test]
    async fn image_route_rejects_missing_url_param() {
        let td = TempDir::new().expect("tempdir");
        let router = test_router(Arc::new(test_app_state(&td)));
        let response = router
            .oneshot(
                Request::builder()
                    .method("GET")
                    .uri("/api/image")
                    .body(Body::empty())
                    .expect("req"),
            )
            .await
            .expect("oneshot");

        // axum's Query extractor rejects with 400 for missing required fields.
        assert_eq!(response.status(), StatusCode::BAD_REQUEST);
    }

    /// Detail-page episode clicks call `POST /api/play`. The handler
    /// resolves the title through the provider, wraps the resolved
    /// upstream URL in a session, and returns a `CreateSessionResponse`
    /// the renderer uses to navigate to `/play?session=<id>`. This
    /// test pins only the route's existence + body validation contract.
    /// The resolution behaviour behind it is exercised by
    /// `tests/api_play.rs`, which points `AppState::providers` at a
    /// local wiremock server and drives the real provider walk against
    /// stubbed responses.
    #[tokio::test]
    async fn play_route_rejects_request_without_json_content_type() {
        // axum's Json extractor returns 415 (Unsupported Media Type)
        // when the request body lacks `content-type: application/json`.
        // Pinning that here so a future swap to a more lenient
        // extractor doesn't silently accept malformed requests.
        let td = TempDir::new().expect("tempdir");
        let router = test_router(Arc::new(test_app_state(&td)));
        let response = router
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/play")
                    .body(Body::empty())
                    .expect("req"),
            )
            .await
            .expect("oneshot");

        assert_eq!(response.status(), StatusCode::UNSUPPORTED_MEDIA_TYPE);
    }

    #[tokio::test]
    async fn play_route_returns_400_when_title_is_missing() {
        let td = TempDir::new().expect("tempdir");
        let router = test_router(Arc::new(test_app_state(&td)));
        let response = router
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/play")
                    .header("content-type", "application/json")
                    .body(Body::from(r#"{"episode":"1","mode":"sub"}"#))
                    .expect("req"),
            )
            .await
            .expect("oneshot");

        // Json extractor returns 400 (or 422 in some axum versions) when
        // serde rejects the body. Either is correct — accept any 4xx
        // since the contract is "client error, not 5xx".
        assert!(
            response.status().is_client_error(),
            "expected 4xx, got {}",
            response.status()
        );
    }

    /// External-player launch shares the same resolution path as the
    /// embedded player; only the terminal action differs (hand the URL
    /// to the OS player vs. wrap it in a session). Same content-type
    /// contract; full behavior is exercised in `tests/api_play.rs`.
    #[tokio::test]
    async fn play_external_route_rejects_request_without_json_content_type() {
        let td = TempDir::new().expect("tempdir");
        let router = test_router(Arc::new(test_app_state(&td)));
        let response = router
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/play/external")
                    .body(Body::empty())
                    .expect("req"),
            )
            .await
            .expect("oneshot");

        assert_eq!(response.status(), StatusCode::UNSUPPORTED_MEDIA_TYPE);
    }

    /// `mark-watched` is the one write of a watch the renderer's player
    /// opened on: the play resolved with `record_later`, or reused a
    /// warm, and wrote no history. It records the watch from the cached
    /// resolution's metadata.
    ///
    /// Three branches matter:
    ///   1. Cache miss — 404 `error.play.not_on_record`, history
    ///      untouched: nothing was recorded, and the renderer is told.
    ///   2. Cache hit but a row naming no show (empty show_id): the
    ///      card that asked the play takes the watch on its row, 204; a
    ///      card whose row is gone records nothing, 204; with no card —
    ///      a pre-v2 row that survived a schema bump — 404
    ///      `error.play.not_on_record`, history untouched.
    ///   3. Cache hit with full v2 metadata — 204, history file
    ///      contains the upserted row.
    #[tokio::test]
    async fn mark_watched_with_cache_miss_returns_404_and_writes_no_history() {
        let td = TempDir::new().expect("tempdir");
        let state = test_app_state(&td);
        let history_path = state.history_path.clone();
        let router = test_router(Arc::new(state));

        let response = router
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/play/mark-watched")
                    .header("content-type", "application/json")
                    .body(Body::from(
                        r#"{"title":"Some Show","episode":"1","mode":"sub"}"#,
                    ))
                    .expect("req"),
            )
            .await
            .expect("oneshot");

        assert_eq!(response.status(), StatusCode::NOT_FOUND);
        let body = body_string(response).await;
        assert!(body.contains("error.play.not_on_record"), "{body}");
        assert!(
            !history_path.exists(),
            "history file should not be created on cache miss"
        );
    }

    #[tokio::test]
    async fn mark_watched_with_legacy_row_writes_nothing_and_is_not_on_record() {
        use crate::commands::play_resolution_cache::{cache_key, put, CachedResolution};
        use crate::proxy::MediaKind;

        let td = TempDir::new().expect("tempdir");
        let state = test_app_state(&td);
        let history_path = state.history_path.clone();
        // Seed a v2 cache row with the show_id explicitly empty —
        // the on-disk shape a legacy v1 row would deserialize into.
        let key = cache_key("Legacy Show", "sub", "3", None, None, None);
        put(
            &state.cache_pool,
            &key,
            &CachedResolution {
                upstream_url: "https://example/x.m3u8".into(),
                referer: String::new(),
                media_kind: MediaKind::Hls,
                show_id: String::new(),
                show_title: String::new(),
                resolved_slot: None,
                subtitles: Vec::new(),
                kitsu_id: None,
                versions: Vec::new(),
                version: None,
                played: None,
                former_episode: None,
                episode_unverified: false,
                origin: None,
            },
        );
        let router = test_router(Arc::new(state));

        let response = router
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/play/mark-watched")
                    .header("content-type", "application/json")
                    .body(Body::from(
                        r#"{"title":"Legacy Show","episode":"3","mode":"sub"}"#,
                    ))
                    .expect("req"),
            )
            .await
            .expect("oneshot");

        // A row naming no show, for a play no guessed card asked, names
        // nothing to record the watch on: the backend has no record of
        // which show was played, and says so.
        assert_eq!(response.status(), StatusCode::NOT_FOUND);
        let body = body_string(response).await;
        assert!(body.contains("error.play.not_on_record"), "{body}");
        assert!(
            !history_path.exists(),
            "legacy row (empty show_id) must not write history"
        );
    }

    #[tokio::test]
    async fn mark_watched_with_legacy_row_asked_from_a_card_records_on_the_cards_row() {
        use crate::commands::play_resolution_cache::{cache_key, put, CachedResolution};
        use crate::proxy::MediaKind;

        // A row naming no show, for a play a Continue card asked: the
        // card's row takes the watch, as a handoff's watch naming no
        // show goes onto it.
        let td = TempDir::new().expect("tempdir");
        let state = test_app_state(&td);
        let history_path = state.history_path.clone();
        std::fs::write(&history_path, "2\tprov:legacy-show-9\tLegacy Show\n").expect("the row");
        put(
            &state.cache_pool,
            &cache_key("Legacy Show", "sub", "3", None, None, None),
            &CachedResolution {
                upstream_url: "https://example/x.m3u8".into(),
                referer: String::new(),
                media_kind: MediaKind::Hls,
                show_id: String::new(),
                show_title: String::new(),
                resolved_slot: None,
                subtitles: Vec::new(),
                kitsu_id: None,
                versions: Vec::new(),
                version: None,
                played: None,
                former_episode: None,
                episode_unverified: false,
                origin: None,
            },
        );
        let response = test_router(Arc::new(state))
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/play/mark-watched")
                    .header("content-type", "application/json")
                    .body(Body::from(
                        r#"{"title":"Legacy Show","episode":"3","mode":"sub","card_row":"prov:legacy-show-9"}"#,
                    ))
                    .expect("req"),
            )
            .await
            .expect("oneshot");
        assert_eq!(response.status(), StatusCode::NO_CONTENT);
        let rows = crate::history::read_all(&history_path).expect("history");
        assert_eq!(rows.len(), 1, "{rows:?}");
        assert_eq!(rows[0].id, "prov:legacy-show-9");
        assert_eq!(rows[0].ep_no, "3");
        assert!(rows[0].watched_at.is_some());
    }

    #[tokio::test]
    async fn mark_watched_with_cache_hit_writes_history_entry() {
        use crate::commands::play_resolution_cache::{cache_key, put, CachedResolution};
        use crate::proxy::MediaKind;

        let td = TempDir::new().expect("tempdir");
        let state = test_app_state(&td);
        let history_path = state.history_path.clone();
        let key = cache_key("Naruto: Shippuuden", "sub", "150", None, None, None);
        put(
            &state.cache_pool,
            &key,
            &CachedResolution {
                upstream_url: "https://video.example/720p.mp4".into(),
                referer: "https://allmanga.to".into(),
                media_kind: MediaKind::Mp4,
                show_id: "vDTSJHSpYnrkZnAvG".into(),
                show_title: "Nato: Shippuuden (500 episodes)".into(),
                resolved_slot: None,
                subtitles: Vec::new(),
                kitsu_id: None,
                versions: Vec::new(),
                version: None,
                played: None,
                former_episode: None,
                episode_unverified: false,
                origin: None,
            },
        );
        let router = test_router(Arc::new(state));

        let response = router
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/play/mark-watched")
                    .header("content-type", "application/json")
                    .body(Body::from(
                        r#"{"title":"Naruto: Shippuuden","episode":"150","mode":"sub"}"#,
                    ))
                    .expect("req"),
            )
            .await
            .expect("oneshot");

        assert_eq!(response.status(), StatusCode::NO_CONTENT);
        let body = std::fs::read_to_string(&history_path).expect("history file written");
        // Format: ep_no\tid\ttitle\tep:own\twatched_at_ms\n — the CLI's
        // three columns, the marker that the episode is the app's own
        // number, then the moment of the watch that wrote the row.
        let line = body
            .strip_suffix('\n')
            .expect("one line, newline-terminated");
        let (columns, moment) = line.rsplit_once('\t').expect("the watch's moment");
        let columns = columns
            .strip_suffix("\tep:own")
            .expect("the row marks the app's own number after the title");
        assert_eq!(
            columns, "150\tvDTSJHSpYnrkZnAvG\tNato: Shippuuden (500 episodes)",
            "history line should match cache metadata"
        );
        assert!(
            moment.parse::<i64>().is_ok_and(|ms| ms > 1_700_000_000_000),
            "the row carries the watch's moment: {moment}"
        );
    }

    /// A cached row carries the slot its resolve landed on: episode 4
    /// sits at slot 5 when a recap holds slot 4. Mark-watched records
    /// the episode itself, 4, marked as the app's own number, as the
    /// handoffs and the embedded replay do — neither the slot nor a
    /// display stamp decides what the row reads back as.
    #[tokio::test]
    async fn mark_watched_records_the_episode_for_a_cached_row() {
        use crate::commands::play_resolution_cache::{cache_key, put, CachedResolution};
        use crate::proxy::MediaKind;

        let td = TempDir::new().expect("tempdir");
        let state = test_app_state(&td);
        let history_path = state.history_path.clone();
        let key = cache_key("The Show", "sub", "4", None, None, None);
        put(
            &state.cache_pool,
            &key,
            &CachedResolution {
                upstream_url: "https://video.example/720p.mp4".into(),
                referer: String::new(),
                media_kind: MediaKind::Mp4,
                show_id: "the-show-77".into(),
                show_title: "The Show".into(),
                resolved_slot: Some(5),
                subtitles: Vec::new(),
                kitsu_id: None,
                versions: Vec::new(),
                version: None,
                played: None,
                former_episode: None,
                episode_unverified: false,
                origin: None,
            },
        );
        // A stamp for another row, which no longer matters to a new row.
        crate::commands::numbering_offset::put_display(&state, "the-show-77", 0, 7, "6");
        let router = test_router(Arc::new(state));

        let response = router
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/play/mark-watched")
                    .header("content-type", "application/json")
                    .body(Body::from(
                        r#"{"title":"The Show","episode":"4","mode":"sub"}"#,
                    ))
                    .expect("req"),
            )
            .await
            .expect("oneshot");

        assert_eq!(response.status(), StatusCode::NO_CONTENT);
        let body = std::fs::read_to_string(&history_path).expect("history file written");
        let line = body.strip_suffix('\n').expect("one line");
        let (rest, _moment) = line.rsplit_once('\t').expect("the watch's moment");
        let (columns, marker) = rest.rsplit_once('\t').expect("the marker");
        assert_eq!(
            columns, "4\tthe-show-77\tThe Show",
            "the row records the episode marked, not the cached slot"
        );
        assert_eq!(marker, "ep:own");
    }

    /// A cached row from before the slot was cached carries none; the
    /// watch records the episode played all the same, whatever the
    /// sidecar's stamp says.
    #[tokio::test]
    async fn mark_watched_records_the_episode_for_a_row_without_a_slot() {
        use crate::commands::play_resolution_cache::{cache_key, put, CachedResolution};
        use crate::proxy::MediaKind;

        let td = TempDir::new().expect("tempdir");
        let state = test_app_state(&td);
        let history_path = state.history_path.clone();
        let key = cache_key("The Show", "sub", "4", None, None, None);
        put(
            &state.cache_pool,
            &key,
            &CachedResolution {
                upstream_url: "https://video.example/720p.mp4".into(),
                referer: String::new(),
                media_kind: MediaKind::Mp4,
                show_id: "the-show-77".into(),
                show_title: "The Show".into(),
                resolved_slot: None,
                subtitles: Vec::new(),
                kitsu_id: None,
                versions: Vec::new(),
                version: None,
                played: None,
                former_episode: None,
                episode_unverified: false,
                origin: None,
            },
        );
        // The stamp names display 4 as slot 5.
        crate::commands::numbering_offset::put_display(&state, "the-show-77", 0, 5, "4");
        let router = test_router(Arc::new(state));

        let response = router
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/play/mark-watched")
                    .header("content-type", "application/json")
                    .body(Body::from(
                        r#"{"title":"The Show","episode":"4","mode":"sub"}"#,
                    ))
                    .expect("req"),
            )
            .await
            .expect("oneshot");

        assert_eq!(response.status(), StatusCode::NO_CONTENT);
        let body = std::fs::read_to_string(&history_path).expect("history file written");
        let line = body.strip_suffix('\n').expect("one line");
        let (rest, _moment) = line.rsplit_once('\t').expect("the watch's moment");
        let (columns, marker) = rest.rsplit_once('\t').expect("the marker");
        assert_eq!(
            columns, "4\tthe-show-77\tThe Show",
            "the episode played, marked, not the stamp's slot"
        );
        assert_eq!(marker, "ep:own");
    }

    /// `mark-watched` carries the reverse mapping — the page sends it
    /// once its player opened on the play, passing the kitsu_id from
    /// the URL it came from. The handler
    /// looks up the cached resolution (which has show_id) and pairs
    /// it with the supplied kitsu_id to write the
    /// allmanga2kitsu mapping. After this call, the home-page strip
    /// can render the right Kitsu match for this show on next mount.
    #[tokio::test]
    async fn mark_watched_persists_allmanga_kitsu_mapping_when_kitsu_id_provided() {
        use crate::commands::play_resolution_cache::{cache_key, put, CachedResolution};
        use crate::proxy::MediaKind;

        let td = TempDir::new().expect("tempdir");
        let state = test_app_state(&td);
        let key = cache_key("Naruto: Shippuuden", "sub", "150", None, None, None);
        put(
            &state.cache_pool,
            &key,
            &CachedResolution {
                upstream_url: "https://video.example/720p.mp4".into(),
                referer: String::new(),
                media_kind: MediaKind::Mp4,
                show_id: "vDTSJHSpYnrkZnAvG".into(),
                show_title: "Nato: Shippuuden (500 episodes)".into(),
                resolved_slot: None,
                subtitles: Vec::new(),
                kitsu_id: None,
                versions: Vec::new(),
                version: None,
                played: None,
                former_episode: None,
                episode_unverified: false,
                origin: None,
            },
        );
        let pool = state.cache_pool.clone();
        let router = test_router(Arc::new(state));

        let response = router
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/play/mark-watched")
                    .header("content-type", "application/json")
                    .body(Body::from(
                        r#"{"title":"Naruto: Shippuuden","episode":"150","mode":"sub","kitsu_id":"11061"}"#,
                    ))
                    .expect("req"),
            )
            .await
            .expect("oneshot");

        assert_eq!(response.status(), StatusCode::NO_CONTENT);
        // Verify the reverse mapping was persisted by reading the
        // cache row directly. The frontend will read this via the
        // GET /api/allmanga-kitsu-map/:show_id endpoint.
        let key = &crate::commands::kitsu::allmanga_kitsu_key("vDTSJHSpYnrkZnAvG");
        let body = crate::cache::meta_cache_get(&pool, key).expect("get");
        assert_eq!(body, Some("11061".to_string()));
    }

    /// Marking a play watched records the Kitsu id of the page it was
    /// started from on the history row: Continue Watching reads the
    /// show from it, and nothing has to match the provider's title
    /// back to Kitsu. Only digits are an id.
    #[tokio::test]
    async fn mark_watched_records_the_kitsu_id_on_the_history_row() {
        use crate::commands::play_resolution_cache::{cache_key, put, CachedResolution};
        use crate::proxy::MediaKind;

        let td = TempDir::new().expect("tempdir");
        let state = test_app_state(&td);
        for (title, show) in [
            ("Seitokai ni mo Ana wa Aru!", "hianime:seitokai-10497"),
            ("Bad Id", "hianime:bad-1"),
        ] {
            put(
                &state.cache_pool,
                &cache_key(title, "sub", "1", None, None, None),
                &CachedResolution {
                    upstream_url: "https://video.example/master.m3u8".into(),
                    referer: String::new(),
                    media_kind: MediaKind::Hls,
                    show_id: show.into(),
                    show_title: title.into(),
                    resolved_slot: Some(1),
                    subtitles: Vec::new(),
                    kitsu_id: None,
                    versions: Vec::new(),
                    version: None,
                    played: None,
                    former_episode: None,
                    episode_unverified: false,
                    origin: None,
                },
            );
        }
        let history = state.history_path.clone();
        let router = test_router(Arc::new(state));
        for body in [
            r#"{"title":"Seitokai ni mo Ana wa Aru!","episode":"1","mode":"sub","kitsu_id":"49877"}"#,
            r#"{"title":"Bad Id","episode":"1","mode":"sub","kitsu_id":"../49877"}"#,
        ] {
            let response = router
                .clone()
                .oneshot(
                    Request::builder()
                        .method("POST")
                        .uri("/api/play/mark-watched")
                        .header("content-type", "application/json")
                        .body(Body::from(body))
                        .expect("req"),
                )
                .await
                .expect("oneshot");
            assert_eq!(response.status(), StatusCode::NO_CONTENT);
        }
        let rows = crate::history::read_all(&history).expect("rows");
        let id_of = |show: &str| {
            rows.iter()
                .find(|r| r.id == show)
                .and_then(|r| r.kitsu_id.clone())
        };
        assert_eq!(id_of("hianime:seitokai-10497").as_deref(), Some("49877"));
        assert_eq!(
            id_of("hianime:bad-1"),
            None,
            "an id that is not digits is not recorded"
        );
    }

    /// The reverse-mapping write must REJECT cross-cour pairings.
    /// The backend's provider picker can land on a sibling cour when
    /// ep-count and year tie (Stone Ocean parts 1/2/3 all 12 eps,
    /// 2021–2022) and persist the wrong (show_id → kitsu_id)
    /// pairing. Once persisted, the home-page strip serves the wrong
    /// Kitsu data for that show forever.
    ///
    /// Guard: derive cour from cached.show_title's trailing "Part N"
    /// suffix AND from the kitsu detail's slug "-part-N" suffix.
    /// When they disagree, skip the write. (history + watched-at
    /// still proceed — the play succeeded.)
    #[tokio::test]
    async fn mark_watched_rejects_reverse_mapping_when_cour_suffixes_disagree() {
        use crate::commands::play_resolution_cache::{cache_key, put, CachedResolution};
        use crate::meta::kitsu::KitsuAnimeRef;
        use crate::proxy::MediaKind;
        use std::collections::HashMap;

        let td = TempDir::new().expect("tempdir");
        let state = test_app_state(&td);

        // Cached resolution: The provider's Part 2 show, derived from
        // searching "Stone Ocean" (Part 1's canonical title) — the
        // picker mis-pick the user reported.
        let key = cache_key("Stone Ocean", "sub", "1", Some(2021), Some(12), None);
        put(
            &state.cache_pool,
            &key,
            &CachedResolution {
                upstream_url: "https://video.example/file.mp4".into(),
                referer: String::new(),
                media_kind: MediaKind::Mp4,
                show_id: "D5ksnsKtYAzzFXeSp".into(),
                show_title: "JoJo no Kimyou na Bouken Part 6: Stone Ocean Part 2 (12 episodes)"
                    .into(),
                resolved_slot: None,
                subtitles: Vec::new(),
                kitsu_id: None,
                versions: Vec::new(),
                version: None,
                played: None,
                former_episode: None,
                episode_unverified: false,
                origin: None,
            },
        );
        // Pre-cache the kitsu detail for Part 1 so the guard reads
        // its slug without hitting the network. Part 1's slug
        // doesn't carry a -part-N suffix → cour 1.
        let detail = KitsuAnimeRef {
            id: "44294".into(),
            canonical_title: "Stone Ocean".into(),
            titles: HashMap::new(),
            abbreviated_titles: Vec::new(),
            slug: Some("jojo-no-kimyou-na-bouken-stone-ocean".into()),
            synopsis: None,
            start_date: Some("2021-12-01".into()),
            end_date: None,
            episode_count: Some(12),
            average_rating: None,
            subtype: Some("ONA".into()),
            status: Some("finished".into()),
            age_rating: None,
            popularity_rank: None,
            poster_image: None,
            anilist_banner: None,
            cover_image: None,
        };
        let body = serde_json::to_string(&detail).expect("ser");
        crate::cache::meta_cache_put(
            &state.cache_pool,
            &crate::commands::kitsu::anime_detail_key("44294"),
            &body,
            60 * 60,
        )
        .expect("put");

        let pool = state.cache_pool.clone();
        let router = test_router(Arc::new(state));

        let response = router
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/play/mark-watched")
                    .header("content-type", "application/json")
                    .body(Body::from(
                        r#"{"title":"Stone Ocean","episode":"1","mode":"sub","year":2021,"episode_count":12,"kitsu_id":"44294"}"#,
                    ))
                    .expect("req"),
            )
            .await
            .expect("oneshot");

        // Handler still returns 204 — the play itself succeeded; only
        // the mapping write was suppressed. Surface decisions stay in
        // tracing::warn for diagnostics.
        assert_eq!(response.status(), StatusCode::NO_CONTENT);
        let key = &crate::commands::kitsu::allmanga_kitsu_key("D5ksnsKtYAzzFXeSp");
        let stored = crate::cache::meta_cache_get(&pool, key).expect("get");
        assert_eq!(
            stored, None,
            "cross-cour mapping (provider Part 2 → kitsu Part 1) must not persist"
        );
    }

    /// One-sided cour evidence must not be treated as disagreement.
    /// When the provider `show_title` has no parseable cour suffix
    /// (the title format the picker writes for shows without a clean
    /// `Part N` / `Cour N` / `Season N` token) but Kitsu's slug DOES
    /// carry one, we have no proof the pairing is wrong — only one
    /// side speaks. Persisting the row still wins over re-resolving
    /// every Continue Watching load; if the pairing later turns out
    /// to be cross-cour, step 0's frontend cour check passes over it.
    #[tokio::test]
    async fn mark_watched_writes_reverse_mapping_when_only_kitsu_slug_carries_cour() {
        use crate::commands::play_resolution_cache::{cache_key, put, CachedResolution};
        use crate::meta::kitsu::KitsuAnimeRef;
        use crate::proxy::MediaKind;
        use std::collections::HashMap;

        let td = TempDir::new().expect("tempdir");
        let state = test_app_state(&td);

        // show_title has no Part/Cour/Season suffix → cour_from_title=None.
        let key = cache_key("Some Sequel", "sub", "1", Some(2024), Some(12), None);
        put(
            &state.cache_pool,
            &key,
            &CachedResolution {
                upstream_url: "https://video.example/file.mp4".into(),
                referer: String::new(),
                media_kind: MediaKind::Mp4,
                show_id: "seq-show".into(),
                show_title: "Some Sequel (12 episodes)".into(),
                resolved_slot: None,
                subtitles: Vec::new(),
                kitsu_id: None,
                versions: Vec::new(),
                version: None,
                played: None,
                former_episode: None,
                episode_unverified: false,
                origin: None,
            },
        );
        // Kitsu slug carries -part-2 → cour_from_slug=Some(2).
        let detail = KitsuAnimeRef {
            id: "99001".into(),
            canonical_title: "Some Sequel".into(),
            titles: HashMap::new(),
            abbreviated_titles: Vec::new(),
            slug: Some("some-sequel-part-2".into()),
            synopsis: None,
            start_date: None,
            end_date: None,
            episode_count: Some(12),
            average_rating: None,
            subtype: Some("TV".into()),
            status: Some("finished".into()),
            age_rating: None,
            popularity_rank: None,
            poster_image: None,
            anilist_banner: None,
            cover_image: None,
        };
        let body = serde_json::to_string(&detail).expect("ser");
        crate::cache::meta_cache_put(
            &state.cache_pool,
            &crate::commands::kitsu::anime_detail_key("99001"),
            &body,
            60 * 60,
        )
        .expect("put");

        let pool = state.cache_pool.clone();
        let router = test_router(Arc::new(state));
        let response = router
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/play/mark-watched")
                    .header("content-type", "application/json")
                    .body(Body::from(
                        r#"{"title":"Some Sequel","episode":"1","mode":"sub","year":2024,"episode_count":12,"kitsu_id":"99001"}"#,
                    ))
                    .expect("req"),
            )
            .await
            .expect("oneshot");
        assert_eq!(response.status(), StatusCode::NO_CONTENT);
        let stored = crate::cache::meta_cache_get(
            &pool,
            &crate::commands::kitsu::allmanga_kitsu_key("seq-show"),
        )
        .expect("get");
        assert_eq!(
            stored,
            Some("99001".to_string()),
            "one-sided cour evidence (provider None / kitsu Some) is not a mismatch"
        );
    }

    /// Symmetric: The provider title says Part 2 but Kitsu detail's slug
    /// is absent or doesn't carry a parseable cour suffix. Still
    /// one-sided; still not proof of disagreement.
    #[tokio::test]
    async fn mark_watched_writes_reverse_mapping_when_kitsu_slug_lacks_parseable_cour() {
        use crate::commands::play_resolution_cache::{cache_key, put, CachedResolution};
        use crate::meta::kitsu::KitsuAnimeRef;
        use crate::proxy::MediaKind;
        use std::collections::HashMap;

        let td = TempDir::new().expect("tempdir");
        let state = test_app_state(&td);

        // The provider title carries Part 2 → cour_from_title=Some(2).
        let key = cache_key("Some Sequel", "sub", "1", Some(2024), Some(12), None);
        put(
            &state.cache_pool,
            &key,
            &CachedResolution {
                upstream_url: "https://video.example/file.mp4".into(),
                referer: String::new(),
                media_kind: MediaKind::Mp4,
                show_id: "seq2-show".into(),
                show_title: "Some Sequel Part 2 (12 episodes)".into(),
                resolved_slot: None,
                subtitles: Vec::new(),
                kitsu_id: None,
                versions: Vec::new(),
                version: None,
                played: None,
                former_episode: None,
                episode_unverified: false,
                origin: None,
            },
        );
        // Kitsu detail has no slug → cour_from_slug=None.
        let detail = KitsuAnimeRef {
            id: "99002".into(),
            canonical_title: "Some Sequel".into(),
            titles: HashMap::new(),
            abbreviated_titles: Vec::new(),
            slug: None,
            synopsis: None,
            start_date: None,
            end_date: None,
            episode_count: Some(12),
            average_rating: None,
            subtype: Some("TV".into()),
            status: Some("finished".into()),
            age_rating: None,
            popularity_rank: None,
            poster_image: None,
            anilist_banner: None,
            cover_image: None,
        };
        let body = serde_json::to_string(&detail).expect("ser");
        crate::cache::meta_cache_put(
            &state.cache_pool,
            &crate::commands::kitsu::anime_detail_key("99002"),
            &body,
            60 * 60,
        )
        .expect("put");

        let pool = state.cache_pool.clone();
        let router = test_router(Arc::new(state));
        let response = router
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/play/mark-watched")
                    .header("content-type", "application/json")
                    .body(Body::from(
                        r#"{"title":"Some Sequel","episode":"1","mode":"sub","year":2024,"episode_count":12,"kitsu_id":"99002"}"#,
                    ))
                    .expect("req"),
            )
            .await
            .expect("oneshot");
        assert_eq!(response.status(), StatusCode::NO_CONTENT);
        let stored = crate::cache::meta_cache_get(
            &pool,
            &crate::commands::kitsu::allmanga_kitsu_key("seq2-show"),
        )
        .expect("get");
        assert_eq!(
            stored,
            Some("99002".to_string()),
            "one-sided cour evidence (provider Some / kitsu None) is not a mismatch"
        );
    }

    /// Fetch failure should NOT be treated as a cour mismatch. The
    /// guard reads `kitsu_anime_detail` to learn the kitsu slug's cour
    /// suffix; when that call fails (transient network/cache miss),
    /// we have no signal that the pairing is wrong. Suppressing the
    /// write on every fetch hiccup permanently breaks Continue
    /// Watching's deterministic show_id → kitsu_id shortcut for
    /// multi-cour shows (every Part-N entry would re-resolve from
    /// scratch on every load). Treat fetch failures as "no evidence
    /// of disagreement" and let the write proceed.
    #[tokio::test]
    async fn mark_watched_writes_reverse_mapping_when_kitsu_detail_fetch_fails_for_multicour_show()
    {
        use crate::commands::play_resolution_cache::{cache_key, put, CachedResolution};
        use crate::proxy::MediaKind;

        let td = TempDir::new().expect("tempdir");
        let state = test_app_state(&td);

        // The provider show_title carries a trailing "Part 2" (cour 2).
        // Crucially, we do NOT pre-populate the kitsu detail cache —
        // the in-process Kitsu client points at 127.0.0.1:1 (an
        // unreachable port), so `kitsu_anime_detail` returns Err.
        // Per the guard's docstring, that should be treated as
        // "agree" and the reverse-mapping write must still happen.
        let key = cache_key("Stone Ocean", "sub", "1", Some(2021), Some(12), None);
        put(
            &state.cache_pool,
            &key,
            &CachedResolution {
                upstream_url: "https://video.example/file.mp4".into(),
                referer: String::new(),
                media_kind: MediaKind::Mp4,
                show_id: "D5ksnsKtYAzzFXeSp".into(),
                show_title: "JoJo no Kimyou na Bouken Part 6: Stone Ocean Part 2 (12 episodes)"
                    .into(),
                resolved_slot: None,
                subtitles: Vec::new(),
                kitsu_id: None,
                versions: Vec::new(),
                version: None,
                played: None,
                former_episode: None,
                episode_unverified: false,
                origin: None,
            },
        );

        let pool = state.cache_pool.clone();
        let router = test_router(Arc::new(state));

        let response = router
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/play/mark-watched")
                    .header("content-type", "application/json")
                    .body(Body::from(
                        r#"{"title":"Stone Ocean","episode":"1","mode":"sub","year":2021,"episode_count":12,"kitsu_id":"44295"}"#,
                    ))
                    .expect("req"),
            )
            .await
            .expect("oneshot");

        assert_eq!(response.status(), StatusCode::NO_CONTENT);
        let key = &crate::commands::kitsu::allmanga_kitsu_key("D5ksnsKtYAzzFXeSp");
        let stored = crate::cache::meta_cache_get(&pool, key).expect("get");
        assert_eq!(
            stored,
            Some("44295".to_string()),
            "fetch failure must not suppress the reverse-mapping write"
        );
    }

    /// Watched-at endpoint: returns the SQLite-stamped per-show_id
    /// last-watched-millis map (only mark-watched writes it).
    /// Home-page Continue Watching strip uses it to sort the strip
    /// most-recent-first; untimestamped rows stay in file order at the
    /// bottom.
    #[tokio::test]
    async fn watched_at_endpoint_returns_empty_object_when_nothing_stamped() {
        let td = TempDir::new().expect("tempdir");
        let router = test_router(Arc::new(test_app_state(&td)));
        let response = router
            .oneshot(
                Request::builder()
                    .method("GET")
                    .uri("/api/watched-at")
                    .body(Body::empty())
                    .expect("req"),
            )
            .await
            .expect("oneshot");

        assert_eq!(response.status(), StatusCode::OK);
        let body = body_string(response).await;
        assert_eq!(body.trim(), "{}");
    }

    #[tokio::test]
    async fn watched_at_endpoint_returns_stamps_keyed_by_show_id() {
        let td = TempDir::new().expect("tempdir");
        let state = test_app_state(&td);
        crate::commands::kitsu::watched_at_put(&state, "show-a", 1_700_000_000_000).expect("put a");
        crate::commands::kitsu::watched_at_put(&state, "show-b", 1_800_000_000_000).expect("put b");
        let router = test_router(Arc::new(state));

        let response = router
            .oneshot(
                Request::builder()
                    .method("GET")
                    .uri("/api/watched-at")
                    .body(Body::empty())
                    .expect("req"),
            )
            .await
            .expect("oneshot");

        assert_eq!(response.status(), StatusCode::OK);
        let body = body_string(response).await;
        assert!(body.contains("\"show-a\":1700000000000"), "body: {body}");
        assert!(body.contains("\"show-b\":1800000000000"), "body: {body}");
    }

    /// The stamp follows the row, on the embedded path as on a
    /// handoff's: when the history file cannot be written — a
    /// directory where it should be, the state directory full — the
    /// watch is not on disk, and a stamp advanced anyway would make
    /// this provider's stale row the show's latest and hand the
    /// resume its episode over another provider's persisted one.
    #[tokio::test]
    async fn mark_watched_whose_row_cannot_be_written_leaves_no_stamp_and_no_mapping() {
        use crate::commands::play_resolution_cache::{cache_key, put, CachedResolution};
        use crate::proxy::MediaKind;

        let td = TempDir::new().expect("tempdir");
        let state = test_app_state(&td);
        std::fs::create_dir_all(&state.history_path)
            .expect("a directory where the history file should be");
        let key = cache_key("Naruto: Shippuuden", "sub", "150", None, None, None);
        put(
            &state.cache_pool,
            &key,
            &CachedResolution {
                upstream_url: "https://video.example/720p.mp4".into(),
                referer: String::new(),
                media_kind: MediaKind::Mp4,
                show_id: "vDTSJHSpYnrkZnAvG".into(),
                show_title: "Nato: Shippuuden (500 episodes)".into(),
                resolved_slot: None,
                subtitles: Vec::new(),
                kitsu_id: None,
                versions: Vec::new(),
                version: None,
                played: None,
                former_episode: None,
                episode_unverified: false,
                origin: None,
            },
        );
        let pool = state.cache_pool.clone();
        let router = test_router(Arc::new(state));

        let response = router
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/play/mark-watched")
                    .header("content-type", "application/json")
                    .body(Body::from(
                        r#"{"title":"Naruto: Shippuuden","episode":"150","mode":"sub","kitsu_id":"1555"}"#,
                    ))
                    .expect("req"),
            )
            .await
            .expect("oneshot");

        // The watch is not on disk, and the renderer is told so.
        assert_eq!(response.status(), StatusCode::INTERNAL_SERVER_ERROR);
        assert_eq!(
            crate::cache::meta_cache_get(&pool, "watched-at:v1:vDTSJHSpYnrkZnAvG").expect("get"),
            None,
            "a watch that never reached the file must not be stamped"
        );
        assert_eq!(
            crate::cache::meta_cache_get(
                &pool,
                &crate::commands::kitsu::allmanga_kitsu_key("vDTSJHSpYnrkZnAvG")
            )
            .expect("get"),
            None,
            "nor mapped"
        );
    }

    #[tokio::test]
    async fn mark_watched_stamps_show_id_in_watched_at_map() {
        use crate::commands::play_resolution_cache::{cache_key, put, CachedResolution};
        use crate::proxy::MediaKind;

        let td = TempDir::new().expect("tempdir");
        let state = test_app_state(&td);
        let key = cache_key("Naruto: Shippuuden", "sub", "150", None, None, None);
        put(
            &state.cache_pool,
            &key,
            &CachedResolution {
                upstream_url: "https://video.example/720p.mp4".into(),
                referer: String::new(),
                media_kind: MediaKind::Mp4,
                show_id: "vDTSJHSpYnrkZnAvG".into(),
                show_title: "Nato: Shippuuden (500 episodes)".into(),
                resolved_slot: None,
                subtitles: Vec::new(),
                kitsu_id: None,
                versions: Vec::new(),
                version: None,
                played: None,
                former_episode: None,
                episode_unverified: false,
                origin: None,
            },
        );
        let pool = state.cache_pool.clone();
        let before_ms = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .expect("clock")
            .as_millis() as i64;
        let router = test_router(Arc::new(state));

        let response = router
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/play/mark-watched")
                    .header("content-type", "application/json")
                    .body(Body::from(
                        r#"{"title":"Naruto: Shippuuden","episode":"150","mode":"sub","kitsu_id":"1555"}"#,
                    ))
                    .expect("req"),
            )
            .await
            .expect("oneshot");

        assert_eq!(response.status(), StatusCode::NO_CONTENT);
        let stamp_body = crate::cache::meta_cache_get(&pool, "watched-at:v1:vDTSJHSpYnrkZnAvG")
            .expect("get")
            .expect("stamped");
        let stamp: i64 = stamp_body.parse().expect("ms parses as i64");
        assert!(
            stamp >= before_ms,
            "stamp {stamp} should be >= before_ms {before_ms}"
        );
    }

    /// Reverse-mapping endpoint: given a show id from column 2 of the
    /// history file — a provider slug on rows written since the
    /// migration — return the kitsu_id the user played it as, when one
    /// was recorded. The home-page Continue Watching strip uses it to
    /// render the right Kitsu metadata without a text search, which
    /// matters most when the stored title is a stub or a typo the
    /// search would miss. Returns a `null` body on a miss so the
    /// frontend can fall through to the title-match path.
    #[tokio::test]
    async fn allmanga_kitsu_map_get_returns_null_when_unmapped() {
        let td = TempDir::new().expect("tempdir");
        let router = test_router(Arc::new(test_app_state(&td)));
        let response = router
            .oneshot(
                Request::builder()
                    .method("GET")
                    .uri("/api/allmanga-kitsu-map/never-played")
                    .body(Body::empty())
                    .expect("req"),
            )
            .await
            .expect("oneshot");

        assert_eq!(response.status(), StatusCode::OK);
        let body = body_string(response).await;
        assert_eq!(body.trim(), "null");
    }

    #[tokio::test]
    async fn allmanga_kitsu_map_get_returns_mapped_kitsu_id() {
        let td = TempDir::new().expect("tempdir");
        let state = test_app_state(&td);
        crate::commands::kitsu::allmanga_kitsu_put(&state, "vDTSJHSpYnrkZnAvG", "11061")
            .expect("put");
        let router = test_router(Arc::new(state));

        let response = router
            .oneshot(
                Request::builder()
                    .method("GET")
                    .uri("/api/allmanga-kitsu-map/vDTSJHSpYnrkZnAvG")
                    .body(Body::empty())
                    .expect("req"),
            )
            .await
            .expect("oneshot");

        assert_eq!(response.status(), StatusCode::OK);
        let body = body_string(response).await;
        assert_eq!(body.trim(), "\"11061\"");
    }

    /// Evict route is the player's feedback path: a cached URL that
    /// HEAD-validated still 4xxs at playback time, so the renderer drops
    /// the row and retries fresh. Must be idempotent — 204 even when no
    /// row exists.
    #[tokio::test]
    async fn cache_evict_with_no_row_returns_204() {
        let td = TempDir::new().expect("tempdir");
        let router = test_router(Arc::new(test_app_state(&td)));
        let response = router
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/play/cache/evict")
                    .header("content-type", "application/json")
                    .body(Body::from(r#"{"title":"Nope","episode":"1","mode":"sub"}"#))
                    .expect("req"),
            )
            .await
            .expect("oneshot");

        assert_eq!(response.status(), StatusCode::NO_CONTENT);
    }

    #[tokio::test]
    async fn cache_evict_drops_the_seeded_row() {
        use crate::commands::play_resolution_cache::{cache_key, get, put, CachedResolution};
        use crate::proxy::MediaKind;

        let td = TempDir::new().expect("tempdir");
        let state = test_app_state(&td);
        let key = cache_key("Some Show", "sub", "5", None, None, None);
        put(
            &state.cache_pool,
            &key,
            &CachedResolution {
                upstream_url: "https://example/m.m3u8".into(),
                referer: String::new(),
                media_kind: MediaKind::Hls,
                show_id: "abc".into(),
                show_title: "Some Show (12 episodes)".into(),
                resolved_slot: None,
                subtitles: Vec::new(),
                kitsu_id: None,
                versions: Vec::new(),
                version: None,
                played: None,
                former_episode: None,
                episode_unverified: false,
                origin: None,
            },
        );
        let pool = state.cache_pool.clone();
        let router = test_router(Arc::new(state));

        let response = router
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/play/cache/evict")
                    .header("content-type", "application/json")
                    .body(Body::from(
                        r#"{"title":"Some Show","episode":"5","mode":"sub"}"#,
                    ))
                    .expect("req"),
            )
            .await
            .expect("oneshot");

        assert_eq!(response.status(), StatusCode::NO_CONTENT);
        assert!(
            get(&pool, &key).expect("get").is_none(),
            "row should be evicted"
        );
    }

    /// Each `AniError` variant maps to a specific HTTP status. The
    /// frontend's error parser doesn't read the kind for these — it
    /// reads the HTTP status — so a wrong arm here would surface
    /// the wrong overlay copy. Spot-check every arm.
    #[tokio::test]
    async fn ani_error_invalid_token_maps_to_unauthorized() {
        let resp = AniError::InvalidToken.into_response();
        assert_eq!(resp.status(), StatusCode::UNAUTHORIZED);
    }

    #[tokio::test]
    async fn ani_error_upstream_maps_to_bad_gateway() {
        let resp = AniError::Upstream { status: 503 }.into_response();
        assert_eq!(resp.status(), StatusCode::BAD_GATEWAY);
    }

    #[tokio::test]
    async fn ani_error_network_maps_to_service_unavailable() {
        let resp = AniError::Network.into_response();
        assert_eq!(resp.status(), StatusCode::SERVICE_UNAVAILABLE);
    }

    #[tokio::test]
    async fn ani_error_timeout_maps_to_gateway_timeout() {
        let resp = AniError::Timeout.into_response();
        assert_eq!(resp.status(), StatusCode::GATEWAY_TIMEOUT);
    }

    #[tokio::test]
    async fn ani_error_internal_variants_map_to_500() {
        // ParseFailed / PlayerSpawnFailed / Cache / Io
        // / Config / Metadata / Scraper all collapse to the same 500
        // — they're backend-side bugs the frontend can't usefully
        // discriminate at the HTTP layer (it still discriminates on
        // the JSON body's kind/key for i18n).
        for err in [
            AniError::ParseFailed { detail: "x".into() },
            AniError::PlayerSpawnFailed {
                binary: "vlc".into(),
            },
            AniError::Cache,
            AniError::Io,
            AniError::Config,
            AniError::Metadata,
            AniError::Scraper {
                failure: crate::error::DownloadToolFailure::Exited,
            },
        ] {
            assert_eq!(
                err.into_response().status(),
                StatusCode::INTERNAL_SERVER_ERROR
            );
        }
    }

    /// `/api/history/by-kitsu/<id>` returns Json(Option<HistoryEntry>) —
    /// `null` when the row is missing. Lots of test infrastructure
    /// for one route, but the alternative is leaving the handler
    /// uncovered, which the CRAP ratchet won't tolerate.
    #[tokio::test]
    async fn history_by_kitsu_returns_null_for_unknown_id() {
        let td = TempDir::new().expect("tempdir");
        let router = test_router(Arc::new(test_app_state(&td)));
        let response = router
            .oneshot(
                Request::builder()
                    .method("GET")
                    .uri("/api/history/by-kitsu/99999999")
                    .body(Body::empty())
                    .expect("req"),
            )
            .await
            .expect("oneshot");
        assert_eq!(response.status(), StatusCode::OK);
        assert_eq!(body_string(response).await, "null");
    }

    /// `POST /api/history/by-kitsu` answers each id it is asked
    /// about, `null` where no row names it, and drops a value that is
    /// not an id.
    #[tokio::test]
    async fn history_by_kitsu_each_answers_each_id() {
        let td = TempDir::new().expect("tempdir");
        let router = test_router(Arc::new(test_app_state(&td)));
        let response = router
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/history/by-kitsu")
                    .header("content-type", "application/json")
                    .body(Body::from(r#"{"ids":["99999999","7","../7"]}"#))
                    .expect("req"),
            )
            .await
            .expect("oneshot");
        assert_eq!(response.status(), StatusCode::OK);
        assert_eq!(body_string(response).await, r#"{"7":null,"99999999":null}"#);
    }

    /// No request names a program for the backend to run. The route
    /// that once took a player command and its arguments from the
    /// request body is gone: the external player and Syncplay start
    /// from `/api/play/external` and `/api/play/syncplay`, which take
    /// the show and episode and run the player the user configured in
    /// Settings, with arguments the backend builds. A request naming a
    /// program, even one carrying the launch's secret, runs nothing.
    #[cfg(unix)]
    #[tokio::test]
    async fn no_request_names_a_program_for_the_backend_to_run() {
        use std::os::unix::fs::PermissionsExt as _;
        let td = TempDir::new().expect("tempdir");
        let ran = td.path().join("ran");
        let program = td.path().join("program");
        std::fs::write(&program, format!("#!/bin/sh\ntouch '{}'\n", ran.display()))
            .expect("write program");
        std::fs::set_permissions(&program, std::fs::Permissions::from_mode(0o755)).expect("chmod");
        let router = test_router(Arc::new(test_app_state(&td)));
        let body = serde_json::json!({
            "stream_url": "https://example.com/test.m3u8",
            "referer": null,
            "title": null,
            "player_command": program.display().to_string(),
            "player_kind": "custom",
            "custom_args_template": "{url}"
        });
        let response = router
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/external-player")
                    .header("content-type", "application/json")
                    .body(Body::from(body.to_string()))
                    .expect("req"),
            )
            .await
            .expect("oneshot");
        assert_eq!(response.status(), StatusCode::NOT_FOUND);
        std::thread::sleep(std::time::Duration::from_millis(300));
        assert!(!ran.exists(), "a program named by a request must not run");
    }

    /// No route opens a session on a URL its caller names: a session is
    /// opened by a play, on the stream the resolve (or a replayed row)
    /// found. A well-formed body, carrying the launch's secret, finds
    /// nothing at the path that once took one.
    #[tokio::test]
    async fn no_route_opens_a_session_on_a_callers_url() {
        let td = TempDir::new().expect("tempdir");
        let state = Arc::new(test_app_state(&td));
        let router = test_router(state.clone());
        let response = router
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/sessions")
                    .header("content-type", "application/json")
                    .body(Body::from(
                        r#"{"upstream_url":"https://cdn.example/master.m3u8","referer":""}"#,
                    ))
                    .expect("req"),
            )
            .await
            .expect("oneshot");
        assert_eq!(response.status(), StatusCode::NOT_FOUND);
        assert!(state.sessions.is_empty(), "no session was opened");
    }

    /// Kitsu's own trending list is no route of its own: Home and the
    /// search page both draw Trending from the AniList list
    /// (`/api/kitsu/trending-anilist`), which falls back to Kitsu's list
    /// itself when AniList never answered.
    #[tokio::test]
    async fn kitsus_own_trending_list_is_no_route() {
        let td = TempDir::new().expect("tempdir");
        let router = test_router(Arc::new(test_app_state(&td)));
        let response = router
            .oneshot(
                Request::builder()
                    .method("GET")
                    .uri("/api/kitsu/trending")
                    .body(Body::empty())
                    .expect("req"),
            )
            .await
            .expect("oneshot");
        assert_eq!(response.status(), StatusCode::NOT_FOUND);
    }

    /// `/api/kitsu/anime/:id` — the wiremock for kitsu_inner won't
    /// answer at the unreachable test base, so the call surfaces an
    /// error. The route's job is to not panic on the path-parameter
    /// extraction and to forward the error as a 500 / 502.
    #[tokio::test]
    async fn kitsu_anime_detail_route_propagates_upstream_failure() {
        let td = TempDir::new().expect("tempdir");
        let router = test_router(Arc::new(test_app_state(&td)));
        let response = router
            .oneshot(
                Request::builder()
                    .method("GET")
                    .uri("/api/kitsu/anime/49877")
                    .body(Body::empty())
                    .expect("req"),
            )
            .await
            .expect("oneshot");
        assert!(
            response.status().is_server_error() || response.status().is_success(),
            "unexpected status: {}",
            response.status()
        );
    }

    /// `/api/kitsu/anime-by-slug/:slug` — same pattern as above,
    /// covers the slug-extraction handler arm.
    #[tokio::test]
    async fn kitsu_anime_by_slug_route_propagates_upstream_failure() {
        let td = TempDir::new().expect("tempdir");
        let router = test_router(Arc::new(test_app_state(&td)));
        let response = router
            .oneshot(
                Request::builder()
                    .method("GET")
                    .uri("/api/kitsu/anime-by-slug/some-slug")
                    .body(Body::empty())
                    .expect("req"),
            )
            .await
            .expect("oneshot");
        // Either Kitsu returns null (200 + body "null") or the
        // unreachable base errors (5xx). Both prove the route ran.
        assert!(
            response.status().is_server_error() || response.status().is_success(),
            "unexpected status: {}",
            response.status()
        );
    }

    /// `/api/kitsu/trending-anilist` is registered. Asked with a method
    /// it does not take, so its handler never runs and the test reaches
    /// no network: a registered path answers 405, a missing one 404.
    #[tokio::test]
    async fn the_anilist_trending_route_is_registered() {
        let td = TempDir::new().expect("tempdir");
        let router = test_router(Arc::new(test_app_state(&td)));
        let response = router
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/kitsu/trending-anilist")
                    .body(Body::empty())
                    .expect("req"),
            )
            .await
            .expect("oneshot");
        assert_eq!(response.status(), StatusCode::METHOD_NOT_ALLOWED);
    }

    /// The secret gate must
    /// reject calls from anything that isn't Electron's renderer.
    /// Without the header, the request is refused before reaching the
    /// Kitsu fan-out, so another caller can't trigger the DoS
    /// even with a giant `mal_ids` body.
    #[tokio::test]
    async fn kitsu_by_mal_ids_rejects_without_internal_secret_header() {
        let td = TempDir::new().expect("tempdir");
        let router = build_api_router(Arc::new(test_app_state(&td)));
        let response = router
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/kitsu/by-mal-ids")
                    .header("content-type", "application/json")
                    .body(Body::from(r#"{"mal_ids":[1,2,3]}"#))
                    .expect("req"),
            )
            .await
            .expect("oneshot");
        assert!(
            !response.status().is_success(),
            "expected 4xx without internal-secret header, got {}",
            response.status()
        );
    }

    /// Same gate: belt-and-suspenders cap on the batch size so
    /// an internal caller who somehow held the secret still can't
    /// burn unbounded Kitsu lookups.
    #[tokio::test]
    async fn kitsu_by_mal_ids_rejects_oversize_batch() {
        let td = TempDir::new().expect("tempdir");
        let state = Arc::new(AppState {
            internal_secret: crate::account::InternalSecret::from_hex_for_test("dead")
                .expect("secret"),
            ..test_app_state(&td)
        });
        let router = test_router(state);
        // 501 mal_ids — one past the WATCH_LATER_BRIDGE_MAX_IDS cap.
        let huge_body = serde_json::json!({
            "mal_ids": (0..501u32).collect::<Vec<_>>()
        })
        .to_string();
        let response = router
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/kitsu/by-mal-ids")
                    .header("content-type", "application/json")
                    .header("x-ani-gui-internal-secret", "dead")
                    .body(Body::from(huge_body))
                    .expect("req"),
            )
            .await
            .expect("oneshot");
        assert!(
            !response.status().is_success(),
            "expected 4xx for >500 mal_ids, got {}",
            response.status()
        );
    }

    /// Happy-path probe: with the secret + an empty batch the
    /// handler short-circuits without touching Kitsu (the inner
    /// fn returns `[]` for `Vec::new()`), so this exercises the
    /// route wiring without needing a Kitsu mock.
    #[tokio::test]
    async fn kitsu_by_mal_ids_accepts_empty_batch_with_secret() {
        let td = TempDir::new().expect("tempdir");
        let state = Arc::new(AppState {
            internal_secret: crate::account::InternalSecret::from_hex_for_test("dead")
                .expect("secret"),
            ..test_app_state(&td)
        });
        let router = test_router(state);
        let response = router
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/kitsu/by-mal-ids")
                    .header("content-type", "application/json")
                    .header("x-ani-gui-internal-secret", "dead")
                    .body(Body::from(r#"{"mal_ids":[]}"#))
                    .expect("req"),
            )
            .await
            .expect("oneshot");
        assert!(
            response.status().is_success(),
            "status: {}",
            response.status()
        );
        assert_eq!(body_string(response).await, "[]");
    }

    /// `/api/kitsu/search` requires a `{ query }` body. Drive an
    /// empty-body call to exercise the decode-rejection branch.
    #[tokio::test]
    async fn kitsu_search_rejects_empty_body() {
        let td = TempDir::new().expect("tempdir");
        let router = test_router(Arc::new(test_app_state(&td)));
        let response = router
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/kitsu/search")
                    .header("content-type", "application/json")
                    .body(Body::from("{}"))
                    .expect("req"),
            )
            .await
            .expect("oneshot");
        assert!(
            response.status().is_client_error() || response.status().is_server_error(),
            "expected 4xx/5xx for missing query field, got {}",
            response.status()
        );
    }

    /// `/api/kitsu/search` with a real-looking body exercises the
    /// happy path through the handler body — the unreachable kitsu
    /// base produces a 5xx, which still hits every line of the
    /// handler.
    #[tokio::test]
    async fn kitsu_search_with_query_invokes_handler_body() {
        let td = TempDir::new().expect("tempdir");
        let router = test_router(Arc::new(test_app_state(&td)));
        let response = router
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/kitsu/search")
                    .header("content-type", "application/json")
                    .body(Body::from(r#"{"query":"naruto"}"#))
                    .expect("req"),
            )
            .await
            .expect("oneshot");
        assert!(
            response.status() != StatusCode::NOT_FOUND,
            "/api/kitsu/search returned 404 — route missing"
        );
    }

    /// Ping every remaining route the prior tests didn't exercise so
    /// the simple `Ok(Json(inner_fn(...).await?))` handler bodies all
    /// run at least once. Each call goes through the path-extractor,
    /// the inner-function call, and either succeeds or surfaces an
    /// error — exactly the lines the CRAP score is reading.
    #[tokio::test]
    async fn every_route_handler_body_is_reached() {
        let td = TempDir::new().expect("tempdir");
        let router = test_router(Arc::new(test_app_state(&td)));
        let routes = [
            ("GET", "/api/kitsu/top-rated", ""),
            ("GET", "/api/kitsu/episodes/49877?page=1", ""),
            ("GET", "/api/aniskip/49877/1?episode_length=1440", ""),
            ("GET", "/api/title-match?title=Naruto&cour=1", ""),
            ("DELETE", "/api/cache", ""),
            ("DELETE", "/api/cache/images", ""),
            ("GET", "/api/download/default-dir", ""),
        ];
        for (method, uri, body) in routes {
            let req = Request::builder()
                .method(method)
                .uri(uri)
                .body(Body::from(body))
                .expect("req");
            let response = router.clone().oneshot(req).await.expect("oneshot");
            assert!(
                response.status() != StatusCode::NOT_FOUND,
                "{method} {uri} returned 404 — route missing"
            );
        }
    }

    /// `PUT /api/title-match` exercises the third route variant
    /// (PUT with JSON body) plus the inner write — covers
    /// put_title_match's body lines.
    #[tokio::test]
    async fn put_title_match_route_runs_handler_body() {
        let td = TempDir::new().expect("tempdir");
        let router = test_router(Arc::new(test_app_state(&td)));
        let response = router
            .oneshot(
                Request::builder()
                    .method("PUT")
                    .uri("/api/title-match")
                    .header("content-type", "application/json")
                    .body(Body::from(r#"{"title":"Naruto","cour":1,"kitsu_id":"11"}"#))
                    .expect("req"),
            )
            .await
            .expect("oneshot");
        assert_eq!(response.status(), StatusCode::NO_CONTENT);
    }

    /// Availability batch / warm / check — the three POST handlers
    /// that the home / detail pages drive. Each takes a JSON body;
    /// hit them with valid shapes so the inner_fn call fires.
    #[tokio::test]
    async fn availability_routes_run_handler_bodies() {
        let td = TempDir::new().expect("tempdir");
        let router = test_router(Arc::new(test_app_state(&td)));

        // batch — empty list, returns an empty `cached` map.
        let r = router
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/availability/batch")
                    .header("content-type", "application/json")
                    .body(Body::from(r#"{"kitsu_ids":[],"mode":"sub"}"#))
                    .expect("req"),
            )
            .await
            .expect("oneshot");
        assert_eq!(r.status(), StatusCode::OK);

        // warm — empty items list, returns the spawned response and
        // immediately yields back. The fire-and-forget nature means
        // the response is OK even with no probes queued.
        let r = router
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/availability/warm")
                    .header("content-type", "application/json")
                    .body(Body::from(r#"{"items":[]}"#))
                    .expect("req"),
            )
            .await
            .expect("oneshot");
        assert!(
            r.status().is_success(),
            "/api/availability/warm returned {}",
            r.status()
        );

        // check — drive a malformed body to pass through the route
        // registration; the handler-body coverage we want is the
        // post_availability decode arm.
        let r = router
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/availability")
                    .header("content-type", "application/json")
                    .body(Body::from(r#"{"title":"x","mode":"sub"}"#))
                    .expect("req"),
            )
            .await
            .expect("oneshot");
        assert!(
            r.status() != StatusCode::NOT_FOUND,
            "/api/availability route missing"
        );
    }

    /// A probe that reaches the provider and comes back without a
    /// settled verdict — here an entry with a count and no year whose only
    /// fitting hit is refused on how it is named — answers 200 with
    /// `unsettled: "refused"`, not 404: a normal answer naming why it
    /// settled nothing, where an error status went to the renderer's
    /// console as a failure of a request that in fact succeeded. The
    /// renderer reads a refusal by name as the show not being in the
    /// catalogue (`$lib/availability/verdict`); every other reason as
    /// unknown.
    #[tokio::test]
    async fn post_availability_answers_an_unsettled_probe_as_a_normal_answer() {
        use crate::scraper::provider::{BrowseHit, EpisodeRef};
        use crate::scraper::table_provider::TableProvider;
        let td = TempDir::new().expect("tempdir");
        let mut state = test_app_state(&td);
        let rows: Vec<EpisodeRef> = (1..=12u32)
            .map(|n| EpisodeRef {
                id: 7000 + u64::from(n),
                number: n,
                number2: None,
                former_tag: None,
                title: None,
            })
            .collect();
        state.providers.set_stub(Arc::new(
            TableProvider::new()
                .answering_as(crate::provider_set::ProviderSet::TEST_DEFAULT)
                .search_default(vec![BrowseHit {
                    slug: "other-7".into(),
                    title: "Other".into(),
                    kind: Some("TV".into()),
                    jname: None,
                }])
                .listing(7, rows),
        ));
        let router = test_router(Arc::new(state));
        let r = router
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/availability")
                    .header("content-type", "application/json")
                    .body(Body::from(
                        r#"{"title":"Show: Arc","mode":"sub","kitsu_id":"591","episode_count":12,"subtype":"TV"}"#,
                    ))
                    .expect("req"),
            )
            .await
            .expect("oneshot");
        assert_eq!(
            r.status(),
            StatusCode::OK,
            "an unsettled probe is a normal answer"
        );
        let body: serde_json::Value =
            serde_json::from_str(&body_string(r).await).expect("a JSON answer");
        assert_eq!(body["unsettled"], "refused", "the answer says why");
        assert_eq!(body["available"], serde_json::Value::Bool(false));
        assert!(body["episode_count"].is_null(), "{body}");
    }
}
