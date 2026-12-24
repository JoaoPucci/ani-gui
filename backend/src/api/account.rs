//! Account integration routes.
//!
//! Extracted to its own submodule (mirroring `api::syncplay`) to keep
//! `api::mod`'s ccn in check — adding the eight new handlers inline
//! would push that file's CRAP score over the ratchet ceiling.
//!
//! Routes mounted by [`router`]:
//!
//! | Method   | Path                                | Purpose |
//! |----------|-------------------------------------|---------|
//! | POST     | /api/account/auth-url/:provider     | Build OAuth authorize URL + return PKCE pair |
//! | POST     | /api/account/exchange-code/:provider | Exchange code for tokens (renderer persists via safeStorage) |
//! | POST     | /api/account/me/:provider           | Fetch profile (Authorization: Bearer header) |
//! | POST     | /api/account/list/:provider         | Fetch + cache list (Authorization: Bearer header) |
//! | GET      | /api/account/list/:provider/cached  | Read cached list (`?user_id=…`) |
//! | DELETE   | /api/account/list/:provider/cache   | Drop cache rows (`?user_id=…`) |
//!
//! Statelessness: the backend holds NO token state. Every authenticated
//! call carries the bearer in `Authorization: Bearer …`. The renderer
//! reads tokens from Electron's `safeStorage` on every call. See
//! `commands::account` doc for the full lifecycle.

use std::sync::Arc;

use axum::extract::{Path, Query, State};
use axum::http::HeaderMap;
use axum::http::StatusCode;
use axum::routing::{delete, get, post};
use axum::{Json, Router};

use crate::account::provider::{ListEntry, ProviderKind, Tokens, UserProfile};
use crate::app::AppState;
use crate::commands::account_failure::{enter, logged, Stage};
use crate::commands::{account, account_edit};
use crate::error::AniError;

/// Mount the account routes onto the given app state. Called from
/// [`crate::api::build_api_router`].
pub fn router() -> Router<Arc<AppState>> {
    Router::new()
        .route("/api/account/auth-url/:provider", post(post_auth_url))
        .route(
            "/api/account/exchange-code/:provider",
            post(post_exchange_code),
        )
        .route("/api/account/refresh/:provider", post(post_refresh))
        .route("/api/account/me/:provider", post(post_me))
        .route("/api/account/update/:provider", post(post_update))
        .route("/api/account/set/:provider", post(post_set))
        .route(
            "/api/account/entry/:provider",
            get(get_entry).delete(delete_entry),
        )
        .route(
            "/api/account/entry/:provider/cached",
            delete(delete_cached_entry),
        )
        .route("/api/account/list/:provider", post(post_list))
        .route("/api/account/list/:provider/cached", get(get_cached_list))
        .route(
            "/api/account/list/:provider/cache",
            delete(delete_list_cache),
        )
        .route(
            "/api/account/list/:provider/cache/all",
            delete(delete_list_cache_all),
        )
}

// Wire types (request/response structs + conversions) live in the
// sibling `account_wire` module so this handler file stays under the
// CRAP ratchet ceiling — see account_wire.rs.
#[path = "account_wire.rs"]
pub(super) mod account_wire;
use account_wire::{
    AuthUrlRequest, AuthUrlResponse, DisconnectFallbackQuery, EntryQuery, EntryView,
    ExchangeCodeRequest, ForgetCachedQuery, RefreshRequest, SetEntryRequest, TokensResponse,
    UpdateProgressRequest,
};

/// When the owner lookup (`account::owner`: answered from the owner
/// memo for a bearer already seen, otherwise a `me()` call) fails,
/// decide whether to fall
/// through to the renderer-supplied identity (still gated by the
/// internal secret). The path is open for `InvalidToken`, and for
/// `Network`,
/// `Upstream` and the tracker's own rejection (`TrackerRejected`) so an
/// offline disconnect can still clear the local cache
/// rows the docs/PRIVACY.md promise to drop. A tracker's rate limit
/// (`RateLimited`, its HTTP 429) is an answer of the same kind as a
/// 5xx — about the tracker's willingness, not the identity — and opens
/// the path too. Other variants (Io, etc.) still propagate as before —
/// they indicate the backend itself is broken, not that the upstream
/// identity can't be reached.
fn me_failure_allows_renderer_fallback(e: &AniError) -> bool {
    matches!(
        e,
        AniError::InvalidToken
            | AniError::Network
            | AniError::Upstream { .. }
            | AniError::TrackerRejected { .. }
            | AniError::RateLimited { .. }
    )
}

/// Resolve the cache-owner user_id for an endpoint that operates on
/// per-user cache rows. Tries the bearer-derived identity first (the
/// only one upstream can vouch for; asked of the tracker once per
/// bearer, then remembered — `account::owner`), and on offline /
/// 401 / 5xx falls back to the renderer-supplied id gated by the
/// internal secret. Used by both the cached-read path and the
/// disconnect-delete path so a single helper enforces the security gate.
async fn resolve_owner_user_id(
    state: &Arc<AppState>,
    kind: ProviderKind,
    tokens: &Tokens,
    headers: &HeaderMap,
    fallback: Option<String>,
) -> Result<String, AniError> {
    match account::owner(state, kind, tokens).await {
        Ok(user_id) => Ok(user_id),
        Err(e) if me_failure_allows_renderer_fallback(&e) => {
            state.internal_secret.validate_header(headers)?;
            fallback.ok_or(e)
        }
        Err(e) => Err(e),
    }
}

// — Handlers — — — — — — — — — — — — — — — — — — — — — — — — — — — — —

fn parse_provider(slug: &str) -> Result<ProviderKind, AniError> {
    ProviderKind::from_slug(slug).ok_or(AniError::Metadata)
}

fn bearer_from_headers(headers: &HeaderMap) -> Result<String, AniError> {
    let auth = headers
        .get(axum::http::header::AUTHORIZATION)
        .ok_or(AniError::InvalidToken)?;
    let raw = auth.to_str().map_err(|_| AniError::InvalidToken)?;
    let token = raw
        .strip_prefix("Bearer ")
        .ok_or(AniError::InvalidToken)?
        .trim();
    if token.is_empty() {
        return Err(AniError::InvalidToken);
    }
    Ok(token.to_owned())
}

async fn post_auth_url(
    State(state): State<Arc<AppState>>,
    Path(provider): Path<String>,
    Json(req): Json<AuthUrlRequest>,
) -> Result<Json<AuthUrlResponse>, AniError> {
    let kind = parse_provider(&provider)?;
    let pkce = req.pkce.into_pkce().ok_or(AniError::Metadata)?;
    let url = account::auth_url(&state, kind, &req.state, &pkce)?;
    Ok(Json(AuthUrlResponse { url }))
}

/// Push watch progress/status to a connected tracker. Returns the
/// upserted entry, or `null` when the show couldn't be mapped to the
/// provider or the tracker no longer has the entry it maps to (the
/// renderer treats `null` as a no-op, not an error).
async fn post_update(
    State(state): State<Arc<AppState>>,
    Path(provider): Path<String>,
    headers: HeaderMap,
    Json(req): Json<UpdateProgressRequest>,
) -> Result<Json<Option<ListEntry>>, AniError> {
    let kind = parse_provider(&provider)?;
    // A failure is warned of with how far the write got (`logged`).
    logged(kind, "progress", async {
        let bearer = bearer_from_headers(&headers)?;
        let tokens = account::tokens_from_bearer(&bearer);
        // Reject empty / typo'd payloads before they reach the upsert.
        let update = account::build_entry_update(req.status.as_deref(), req.progress, req.score)?;
        let kitsu_id = crate::kitsu_id::require(&req.kitsu_id)?;
        // push_progress writes the cache through under its per-show lock
        // so the cached list reflects a started title, and keeps it under
        // the lock so a stale write can't clobber an explicit edit.
        account::push_progress(&state, kind, &tokens, kitsu_id, update).await
    })
    .await
    .map(Json)
}

/// Explicit detail-page list edit: write the user's deliberate status /
/// progress to the tracker verbatim (no monotonic guard — they can
/// correct an over-count downward). Returns the upserted entry, or
/// `null` when the show couldn't be mapped to the provider or the
/// tracker no longer has the entry it maps to (nothing was written).
async fn post_set(
    State(state): State<Arc<AppState>>,
    Path(provider): Path<String>,
    headers: HeaderMap,
    Json(req): Json<SetEntryRequest>,
) -> Result<Json<Option<ListEntry>>, AniError> {
    let kind = parse_provider(&provider)?;
    logged(kind, "set", async {
        let bearer = bearer_from_headers(&headers)?;
        let tokens = account::tokens_from_bearer(&bearer);
        let update = account::build_entry_update(req.status.as_deref(), req.progress, None)?;
        let kitsu_id = crate::kitsu_id::require(&req.kitsu_id)?;
        // set_entry writes verbatim (no monotonic guard) and force-upserts
        // the cache so a downward correction reflects immediately.
        account_edit::set_entry(&state, kind, &tokens, kitsu_id, update).await
    })
    .await
    .map(Json)
}

/// Read the user's live current entry for a show so the detail-page
/// editor opens on the real tracker state. `null` when the show isn't on
/// the list or isn't mapped to the provider — which includes a show
/// mapped to an entry the tracker answers it no longer has (404/410), so
/// that answer is not a 502 the renderer would retry.
async fn get_entry(
    State(state): State<Arc<AppState>>,
    Path(provider): Path<String>,
    headers: HeaderMap,
    Query(q): Query<EntryQuery>,
) -> Result<Json<Option<EntryView>>, AniError> {
    let kind = parse_provider(&provider)?;
    let current = logged(kind, "entry", async {
        let bearer = bearer_from_headers(&headers)?;
        let tokens = account::tokens_from_bearer(&bearer);
        let kitsu_id = crate::kitsu_id::require(&q.kitsu_id)?;
        account_edit::get_entry(&state, kind, &tokens, kitsu_id).await
    })
    .await?;
    let view = current.map(|c| EntryView {
        status: account::status_to_snake(c.status).to_owned(),
        progress: c.progress_episodes,
    });
    Ok(Json(view))
}

/// Map `remove_entry`'s result to a status: 204 when a tracker entry was
/// actually removed (or was already gone — idempotent, which includes an
/// entry the tracker no longer has at all), 404 when no connected
/// provider maps this show so nothing could be removed. The 404
/// matters for the renderer's multi-tracker fan-out: it counts any
/// resolved DELETE as a successful removal, so an unmappable provider must
/// reject rather than mask a real provider's failed delete (mirrors the
/// set path replying `null` for an unmappable show). The renderer sends a
/// DELETE only where its live read found the entry; an absent one is
/// cleared from the cache through [`delete_cached_entry`] instead.
fn remove_entry_status(removed: bool) -> StatusCode {
    if removed {
        StatusCode::NO_CONTENT
    } else {
        StatusCode::NOT_FOUND
    }
}

/// Remove a show from the user's tracker list (editor "Remove").
/// Idempotent: 204 whether or not a row existed — or the tracker still
/// has the entry at all — as long as the show maps to the provider; 404
/// when it doesn't (see [`remove_entry_status`]).
async fn delete_entry(
    State(state): State<Arc<AppState>>,
    Path(provider): Path<String>,
    headers: HeaderMap,
    Query(q): Query<EntryQuery>,
) -> Result<StatusCode, AniError> {
    let kind = parse_provider(&provider)?;
    logged(kind, "remove", async {
        let bearer = bearer_from_headers(&headers)?;
        let tokens = account::tokens_from_bearer(&bearer);
        let kitsu_id = crate::kitsu_id::require(&q.kitsu_id)?;
        account_edit::remove_entry(&state, kind, &tokens, kitsu_id).await
    })
    .await
    .map(remove_entry_status)
}

/// Clear one show's cached row for one user, asking the tracker nothing:
/// the renderer's removal calls it for a tracker whose live read found
/// no entry, so a stale row leaves the cache without a DELETE the
/// tracker would spend allowance on. No bearer, so it cannot ask the
/// tracker; the renderer-only internal secret keeps other origins out.
/// 204 whether or not a row was there, or the show maps at all.
async fn delete_cached_entry(
    State(state): State<Arc<AppState>>,
    Path(provider): Path<String>,
    headers: HeaderMap,
    Query(q): Query<ForgetCachedQuery>,
) -> Result<StatusCode, AniError> {
    let kind = parse_provider(&provider)?;
    logged(kind, "forget", async {
        state.internal_secret.validate_header(&headers)?;
        let kitsu_id = crate::kitsu_id::require(&q.kitsu_id)?;
        account_edit::forget_cached_entry(&state, kind, kitsu_id, &q.user_id).await
    })
    .await
    .map(|()| StatusCode::NO_CONTENT)
}

async fn post_exchange_code(
    State(state): State<Arc<AppState>>,
    Path(provider): Path<String>,
    Json(req): Json<ExchangeCodeRequest>,
) -> Result<Json<TokensResponse>, AniError> {
    let kind = parse_provider(&provider)?;
    logged(kind, "sign_in", async {
        let pkce = req.pkce.into_pkce().ok_or(AniError::Metadata)?;
        enter(Stage::Token);
        account::exchange_code(&state, kind, &req.code, &pkce).await
    })
    .await
    .map(|tokens| Json(tokens.into()))
}

/// Exchange a refresh token for a fresh access token (and rotated
/// refresh token). The renderer calls this when a persisted token has
/// expired but carries a refresh token — chiefly MAL's ~1h access
/// token — and re-persists the response via safeStorage, so the
/// provider stays connected instead of being forced back through
/// OAuth. Stateless: the renderer supplies the refresh token. A token
/// the provider refuses answers 401 `error.account.refresh_rejected`; a
/// provider that did not answer keeps its own error (502, 503, 429), so
/// the renderer can tell a dead sign-in from an unreachable tracker.
async fn post_refresh(
    State(state): State<Arc<AppState>>,
    Path(provider): Path<String>,
    Json(req): Json<RefreshRequest>,
) -> Result<Json<TokensResponse>, AniError> {
    let kind = parse_provider(&provider)?;
    logged(kind, "renewal", async {
        enter(Stage::Token);
        account::refresh_tokens(&state, kind, &req.refresh_token).await
    })
    .await
    .map(|tokens| Json(tokens.into()))
}

async fn post_me(
    State(state): State<Arc<AppState>>,
    Path(provider): Path<String>,
    headers: HeaderMap,
) -> Result<Json<UserProfile>, AniError> {
    let kind = parse_provider(&provider)?;
    logged(kind, "profile", async {
        let bearer = bearer_from_headers(&headers)?;
        let tokens = account::tokens_from_bearer(&bearer);
        enter(Stage::Read);
        account::me(&state, kind, &tokens).await
    })
    .await
    .map(Json)
}

async fn post_list(
    State(state): State<Arc<AppState>>,
    Path(provider): Path<String>,
    headers: HeaderMap,
) -> Result<Json<Vec<ListEntry>>, AniError> {
    // Previously this accepted `user_id` from
    // the request body and used it as the cache-write owner. A
    // cross-origin page with its own valid bearer could choose any
    // other user_id and poison that target's local cache. Like the
    // cached read/delete paths, derive the owner from the bearer — as
    // the tracker names it, asked once per bearer and then remembered
    // — the bearer is the only identity input the backend trusts.
    let kind = parse_provider(&provider)?;
    logged(kind, "list", async {
        let bearer = bearer_from_headers(&headers)?;
        let tokens = account::tokens_from_bearer(&bearer);
        account::list_for_bearer(&state, kind, &tokens).await
    })
    .await
    .map(Json)
}

async fn get_cached_list(
    State(state): State<Arc<AppState>>,
    Path(provider): Path<String>,
    headers: HeaderMap,
    Query(q): Query<DisconnectFallbackQuery>,
) -> Result<Json<Vec<ListEntry>>, AniError> {
    // Previously this required a live `me()` to
    // succeed, which defeated the local cache the moment the user went
    // offline or AniList threw 5xx — exactly when the cached read is
    // most useful. Resolve through the shared helper so the bearer-
    // derived identity wins when known or reachable, with the
    // renderer-only internal-secret-gated fallback covering outage
    // paths. The rule that the trusted path takes no caller-supplied
    // user_id is still honoured: the fallback id is only consulted
    // after the owner lookup fails for offline/401/429/5xx AND the
    // renderer secret authenticates the request as coming from the
    // Electron preload.
    let kind = parse_provider(&provider)?;
    logged(kind, "cached_list", async {
        let bearer = bearer_from_headers(&headers)?;
        let tokens = account::tokens_from_bearer(&bearer);
        enter(Stage::Owner);
        let user_id =
            resolve_owner_user_id(&state, kind, &tokens, &headers, q.fallback_user_id).await?;
        enter(Stage::Cache);
        account::cached_list(&state, kind, &user_id)
    })
    .await
    .map(Json)
}

async fn delete_list_cache(
    State(state): State<Arc<AppState>>,
    Path(provider): Path<String>,
    headers: HeaderMap,
    Query(q): Query<DisconnectFallbackQuery>,
) -> Result<StatusCode, AniError> {
    // Shared resolver
    // so the same security gate covers the disconnect-delete and the
    // cached-read paths. The bearer-derived owner wins when known or
    // reachable; an owner lookup failing offline / 401 / 429 / 5xx falls
    // through to the renderer-supplied id gated by the internal secret.
    let kind = parse_provider(&provider)?;
    logged(kind, "disconnect", async {
        let bearer = bearer_from_headers(&headers)?;
        let tokens = account::tokens_from_bearer(&bearer);
        enter(Stage::Owner);
        let user_id =
            resolve_owner_user_id(&state, kind, &tokens, &headers, q.fallback_user_id).await?;
        enter(Stage::Cache);
        account::clear_cache(&state, kind, &user_id)
    })
    .await
    .map(|()| StatusCode::NO_CONTENT)
}

/// Provider-wide cache wipe — no bearer, no user_id, just the
/// renderer-only internal secret. The
/// orphan-token disconnect path (hydrate found the token file
/// unreadable, so the store has no account) has no `user_id` to pass
/// to the per-user delete and no live bearer to authenticate one.
/// Gating on the internal secret keeps cross-origin tabs out — only
/// the Electron renderer learned the 32-byte secret at startup.
async fn delete_list_cache_all(
    State(state): State<Arc<AppState>>,
    Path(provider): Path<String>,
    headers: HeaderMap,
) -> Result<StatusCode, AniError> {
    state.internal_secret.validate_header(&headers)?;
    let kind = parse_provider(&provider)?;
    account::clear_provider_cache(&state, kind)?;
    Ok(StatusCode::NO_CONTENT)
}

#[cfg(test)]
#[path = "account_test.rs"]
mod tests;

#[cfg(test)]
#[path = "account_failure_log_test.rs"]
mod failure_log_tests;
