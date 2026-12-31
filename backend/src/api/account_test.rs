//! Tests for `crate::api::account`. Extracted via `#[path]` so the
//! route + extractor wiring complexity doesn't push `account.rs`'s
//! CCN past the ratchet — per `project_crap_inline_test_gotcha`.

use super::*;
use axum::http::header::AUTHORIZATION;

#[test]
fn parse_provider_accepts_known_slugs() {
    assert_eq!(parse_provider("anilist").unwrap(), ProviderKind::AniList);
    assert_eq!(parse_provider("mal").unwrap(), ProviderKind::MyAnimeList);
    assert_eq!(parse_provider("inhouse").unwrap(), ProviderKind::InHouse);
}

#[test]
fn parse_provider_rejects_unknown_slugs() {
    assert!(matches!(parse_provider(""), Err(AniError::Metadata)));
    assert!(matches!(parse_provider("anil"), Err(AniError::Metadata)));
    assert!(matches!(parse_provider("AniList"), Err(AniError::Metadata)));
}

#[test]
fn bearer_from_headers_extracts_token() {
    let mut h = HeaderMap::new();
    h.insert(AUTHORIZATION, "Bearer abc123".parse().unwrap());
    assert_eq!(bearer_from_headers(&h).unwrap(), "abc123");
}

#[test]
fn bearer_from_headers_rejects_missing() {
    let h = HeaderMap::new();
    assert!(matches!(
        bearer_from_headers(&h),
        Err(AniError::InvalidToken)
    ));
}

#[test]
fn bearer_from_headers_rejects_wrong_scheme() {
    let mut h = HeaderMap::new();
    h.insert(AUTHORIZATION, "Basic abc".parse().unwrap());
    assert!(matches!(
        bearer_from_headers(&h),
        Err(AniError::InvalidToken)
    ));
}

#[test]
fn bearer_from_headers_rejects_empty_token() {
    let mut h = HeaderMap::new();
    h.insert(AUTHORIZATION, "Bearer ".parse().unwrap());
    assert!(matches!(
        bearer_from_headers(&h),
        Err(AniError::InvalidToken)
    ));
}

#[test]
fn bearer_from_headers_accepts_extra_whitespace_after_scheme() {
    use axum::http::HeaderMap;
    let mut h = HeaderMap::new();
    h.insert(AUTHORIZATION, "Bearer    spaced-token  ".parse().unwrap());
    assert_eq!(bearer_from_headers(&h).unwrap(), "spaced-token");
}

// ─── Router-level tests ──────────────────────────────────────────────
//
// These exercise the handler bodies through the real axum router so
// the lines they touch get attributed to `api/account.rs` by lcov. The
// upstream-network calls (`account::me` → AniList GraphQL) can't reach
// anything in tests: the state's clients are offline
// (`crate::offline`), so the call fails at once on this machine, as it
// does for a user with no network. We either:
//
//   - pin paths that bail BEFORE the upstream call (missing/bad
//     bearer, unknown provider slug, malformed JSON), or
//   - exercise the paths an offline owner lookup takes (the cached
//     read's and the disconnect's fallback, and its secret gate).
//
// Coverage for the `account.rs` ratchet: the security gate on the
// disconnect fallback landed without test cover for the handler body,
// which pushed CRAP over the ceiling.

use axum::body::Body;
use axum::http::{Request, StatusCode};
use http_body_util::BodyExt;
use std::sync::Arc;
use tempfile::TempDir;
use tower::ServiceExt;

use crate::account::InternalSecret;
use crate::app::AppState;
use crate::meta::kitsu::KitsuClient;
use crate::proxy::{AppSecret, ProxyOrigin, SessionTable};

fn test_state(td: &TempDir) -> Arc<AppState> {
    Arc::new(AppState {
        secret: AppSecret::random(),
        sessions: SessionTable::new(),
        proxy_http: crate::offline::client(),
        host_budget: crate::proxy::host_budget::HostBudget::fresh(),
        meta_http: crate::offline::client(),
        proxy_origin: ProxyOrigin::new("127.0.0.1", 12_345),
        bundled_bin: None,
        legacy_sweep: crate::legacy_script::SweepReport::default(),
        history_path: td.path().join("history"),
        providers: crate::provider_set::ProviderSet::for_tests(),
        image_cache_dir: td.path().join("images"),
        cache_pool: crate::cache::open_in_memory().expect("in-mem pool"),
        kitsu: KitsuClient::new(crate::offline::client()),
        config_path: td.path().join("config.toml"),
        state_dir: td.path().join("state"),
        internal_secret: InternalSecret::from_hex_for_test("dead").unwrap(),
        mal_refresh: crate::meta::mal_user::MalRefreshState::new(),
        account_write_locks: crate::commands::account::AccountWriteLocks::new(),
        availability_refreshes: crate::commands::availability_refresh::AvailabilityRefreshes::new(),
        ids_reads: crate::commands::IdsReads::new(),
        detail_reads: crate::commands::DetailReads::new(),
        fill_lookups: crate::commands::FillLookups::new(),
        flags: crate::flags::FlagStore::fixed(crate::flags::DECLARED),
    })
}

/// Like [`test_state`] but with the Kitsu client pointed at a wiremock
/// server, so id-resolution can be driven (e.g. an unmappable show).
fn test_state_with_kitsu(td: &TempDir, kitsu_uri: &str) -> Arc<AppState> {
    Arc::new(AppState {
        secret: AppSecret::random(),
        sessions: SessionTable::new(),
        proxy_http: crate::offline::client(),
        host_budget: crate::proxy::host_budget::HostBudget::fresh(),
        meta_http: crate::offline::client(),
        proxy_origin: ProxyOrigin::new("127.0.0.1", 12_345),
        bundled_bin: None,
        legacy_sweep: crate::legacy_script::SweepReport::default(),
        history_path: td.path().join("history"),
        providers: crate::provider_set::ProviderSet::for_tests(),
        image_cache_dir: td.path().join("images"),
        cache_pool: crate::cache::open_in_memory().expect("in-mem pool"),
        kitsu: KitsuClient::with_base(crate::offline::client(), kitsu_uri),
        config_path: td.path().join("config.toml"),
        state_dir: td.path().join("state"),
        internal_secret: InternalSecret::from_hex_for_test("dead").unwrap(),
        mal_refresh: crate::meta::mal_user::MalRefreshState::new(),
        account_write_locks: crate::commands::account::AccountWriteLocks::new(),
        availability_refreshes: crate::commands::availability_refresh::AvailabilityRefreshes::new(),
        ids_reads: crate::commands::IdsReads::new(),
        detail_reads: crate::commands::DetailReads::new(),
        fill_lookups: crate::commands::FillLookups::new(),
        flags: crate::flags::FlagStore::fixed(crate::flags::DECLARED),
    })
}

async fn body_text(resp: axum::response::Response) -> String {
    let bytes = resp.into_body().collect().await.unwrap().to_bytes();
    String::from_utf8(bytes.to_vec()).unwrap()
}

#[tokio::test]
async fn post_auth_url_rejects_unknown_provider() {
    let td = TempDir::new().unwrap();
    let r = router()
        .with_state(test_state(&td))
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/account/auth-url/unknown")
                .header("content-type", "application/json")
                .body(Body::from(
                    r#"{"state":"x","pkce":{"verifier":"v","challenge":"c","method":"plain"}}"#,
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    // parse_provider returns Metadata, which IntoResponse maps to a
    // structured error response — the exact status varies by error
    // kind, but it's never 2xx.
    assert!(!r.status().is_success());
}

#[tokio::test]
async fn post_auth_url_rejects_invalid_pkce_method() {
    let td = TempDir::new().unwrap();
    let r = router()
        .with_state(test_state(&td))
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/account/auth-url/anilist")
                .header("content-type", "application/json")
                .body(Body::from(
                    r#"{"state":"x","pkce":{"verifier":"v","challenge":"c","method":"junk"}}"#,
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert!(!r.status().is_success());
}

#[tokio::test]
async fn post_auth_url_builds_anilist_url_for_plain_pkce() {
    let td = TempDir::new().unwrap();
    let r = router()
        .with_state(test_state(&td))
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/account/auth-url/anilist")
                .header("content-type", "application/json")
                .body(Body::from(
                    r#"{"state":"csrf","pkce":{"verifier":"v","challenge":"c","method":"plain"}}"#,
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(r.status(), StatusCode::OK);
    let body = body_text(r).await;
    assert!(body.contains("anilist.co"), "got: {body}");
}

#[tokio::test]
async fn post_me_requires_bearer() {
    let td = TempDir::new().unwrap();
    let r = router()
        .with_state(test_state(&td))
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/account/me/anilist")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert!(!r.status().is_success());
}

#[tokio::test]
async fn post_set_requires_bearer() {
    let td = TempDir::new().unwrap();
    let r = router()
        .with_state(test_state(&td))
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/account/set/anilist")
                .header("content-type", "application/json")
                .body(Body::from(r#"{"kitsu_id":"1","status":"planning"}"#))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(r.status(), StatusCode::UNAUTHORIZED);
}

#[tokio::test]
async fn get_entry_requires_bearer() {
    let td = TempDir::new().unwrap();
    let r = router()
        .with_state(test_state(&td))
        .oneshot(
            Request::builder()
                .method("GET")
                .uri("/api/account/entry/anilist?kitsu_id=1")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(r.status(), StatusCode::UNAUTHORIZED);
}

#[tokio::test]
async fn delete_entry_requires_bearer() {
    let td = TempDir::new().unwrap();
    let r = router()
        .with_state(test_state(&td))
        .oneshot(
            Request::builder()
                .method("DELETE")
                .uri("/api/account/entry/anilist?kitsu_id=1")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(r.status(), StatusCode::UNAUTHORIZED);
}

#[tokio::test]
async fn delete_entry_returns_not_found_when_no_provider_maps_the_show() {
    // An unmappable provider removed nothing, so the
    // route must NOT answer 204 — the renderer's removeEntryAcrossTrackers
    // counts any resolved DELETE as a successful removal, which would let an
    // unmappable provider's 204 mask a real provider's failed delete. We
    // return 404 instead; the renderer's per-provider catch treats the
    // rejected call as not-removed, mirroring the set path's null handling.
    use wiremock::matchers::{method, path};
    let kitsu = wiremock::MockServer::start().await;
    wiremock::Mock::given(method("GET"))
        .and(path("/anime/999"))
        .respond_with(
            wiremock::ResponseTemplate::new(200)
                .set_body_string(r#"{"data":{"id":"999","type":"anime"},"included":[]}"#),
        )
        .mount(&kitsu)
        .await;
    let td = TempDir::new().unwrap();
    let r = router()
        .with_state(test_state_with_kitsu(&td, &kitsu.uri()))
        .oneshot(
            Request::builder()
                .method("DELETE")
                .uri("/api/account/entry/mal?kitsu_id=999")
                .header("authorization", "Bearer tok")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(r.status(), StatusCode::NOT_FOUND);
}

#[test]
fn remove_entry_status_distinguishes_removed_from_unmappable() {
    assert_eq!(remove_entry_status(true), StatusCode::NO_CONTENT);
    assert_eq!(remove_entry_status(false), StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn post_list_requires_bearer() {
    let td = TempDir::new().unwrap();
    let r = router()
        .with_state(test_state(&td))
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/account/list/anilist")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert!(!r.status().is_success());
}

#[tokio::test]
async fn get_cached_list_requires_bearer() {
    let td = TempDir::new().unwrap();
    let r = router()
        .with_state(test_state(&td))
        .oneshot(
            Request::builder()
                .method("GET")
                .uri("/api/account/list/anilist/cached")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert!(!r.status().is_success());
}

#[tokio::test]
async fn delete_list_cache_requires_bearer() {
    let td = TempDir::new().unwrap();
    let r = router()
        .with_state(test_state(&td))
        .oneshot(
            Request::builder()
                .method("DELETE")
                .uri("/api/account/list/anilist/cache")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert!(!r.status().is_success());
}

#[tokio::test]
async fn post_update_requires_bearer() {
    let td = TempDir::new().unwrap();
    let r = router()
        .with_state(test_state(&td))
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/account/update/anilist")
                .header("content-type", "application/json")
                .body(Body::from(r#"{"kitsu_id":"1","progress":1}"#))
                .unwrap(),
        )
        .await
        .unwrap();
    assert!(!r.status().is_success());
}

#[tokio::test]
async fn post_exchange_code_rejects_unknown_provider() {
    let td = TempDir::new().unwrap();
    let r = router()
        .with_state(test_state(&td))
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/account/exchange-code/unknown")
                .header("content-type", "application/json")
                .body(Body::from(
                    r#"{"code":"c","pkce":{"verifier":"v","challenge":"c","method":"plain"}}"#,
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert!(!r.status().is_success());
}

#[tokio::test]
async fn post_refresh_rejects_unknown_provider() {
    let td = TempDir::new().unwrap();
    let r = router()
        .with_state(test_state(&td))
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/account/refresh/unknown")
                .header("content-type", "application/json")
                .body(Body::from(r#"{"refresh_token":"rt"}"#))
                .unwrap(),
        )
        .await
        .unwrap();
    assert!(!r.status().is_success());
}

#[tokio::test]
async fn post_refresh_inhouse_has_no_provider() {
    // `inhouse` parses as a valid slug but has no provider impl, so
    // refresh_tokens hits the provider_for_kind None arm and errors —
    // no upstream network, but the handler + wrapper bodies execute.
    let td = TempDir::new().unwrap();
    let r = router()
        .with_state(test_state(&td))
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/account/refresh/inhouse")
                .header("content-type", "application/json")
                .body(Body::from(r#"{"refresh_token":"rt"}"#))
                .unwrap(),
        )
        .await
        .unwrap();
    assert!(!r.status().is_success());
}

#[test]
fn me_failure_allows_fallback_for_invalid_token() {
    assert!(me_failure_allows_renderer_fallback(&AniError::InvalidToken));
}

#[test]
fn me_failure_allows_fallback_for_network_outage() {
    // Offline disconnects must still be able to
    // clear the local cache rows docs/PRIVACY.md promises to drop.
    assert!(me_failure_allows_renderer_fallback(&AniError::Network));
}

#[tokio::test]
async fn me_failure_allows_fallback_for_a_tracker_rejection() {
    // A tracker rejecting the profile request (a 403, say) is no more
    // the backend's own fault than a 5xx: the disconnect's cache clear
    // still falls back to the renderer's identity.
    use crate::account::provider::UserListProvider;
    let server = wiremock::MockServer::start().await;
    wiremock::Mock::given(wiremock::matchers::any())
        .respond_with(wiremock::ResponseTemplate::new(403))
        .mount(&server)
        .await;
    let provider = crate::meta::mal_user::MalProvider::with_bases(
        reqwest::Client::new(),
        server.uri(),
        server.uri(),
        crate::meta::mal_user::MalRefreshState::new(),
    );
    let err = provider
        .me(&crate::account::provider::Tokens {
            access_token: "t".into(),
            refresh_token: None,
            expires_at_epoch_s: i64::MAX,
        })
        .await
        .expect_err("rejected");
    assert!(me_failure_allows_renderer_fallback(&err), "{err:?}");
}

#[test]
fn me_failure_allows_fallback_for_upstream_5xx() {
    // A transient AniList 5xx during disconnect
    // shouldn't strand the cache rows.
    assert!(me_failure_allows_renderer_fallback(&AniError::Upstream {
        status: 503
    }));
}

#[test]
fn me_failure_rejects_fallback_for_other_variants() {
    // Anything else (Io, Metadata, etc.) is a real backend / data
    // bug, not a renderer-driven retry signal — propagate as-is.
    assert!(!me_failure_allows_renderer_fallback(&AniError::Io));
    assert!(!me_failure_allows_renderer_fallback(&AniError::Metadata));
}

/// When a connected user is offline or
/// AniList is throwing 5xx, the cached endpoint must still serve
/// the local rows it was added to provide (Watch Later rail).
/// Mirror the disconnect fallback: try `me()` first for upstream-
/// validated identity, but when it fails for offline/401/5xx fall
/// back to the renderer-supplied user_id gated by the internal
/// secret. Without that, cached consumers lose their list at
/// exactly the moment the upstream round-trip is unavailable —
/// the opposite of what a local cache is for.
#[tokio::test]
async fn get_cached_list_serves_rows_when_offline_with_secret_fallback() {
    use crate::account::cache;
    use crate::account::provider::{ListEntry, ProviderKind, ProviderMediaId};
    use crate::account::status::ListStatus;

    let td = TempDir::new().unwrap();
    let state = test_state(&td);
    let row = ListEntry {
        provider: ProviderKind::AniList,
        media_id: ProviderMediaId(11_061),
        mal_id: Some(11_061),
        status: ListStatus::Watching,
        progress_episodes: 5,
        score_0_to_100: None,
        updated_at_epoch_s: 1_700_000_000,
        title: "Hunter x Hunter".to_string(),
    };
    cache::write_entries(&state.cache_pool, ProviderKind::AniList, "u7", &[row]).unwrap();

    let r = router()
        .with_state(state)
        .oneshot(
            Request::builder()
                .method("GET")
                .uri("/api/account/list/anilist/cached?fallback_user_id=u7")
                .header("authorization", "Bearer not-a-real-bearer")
                .header("x-ani-gui-internal-secret", "dead")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert!(r.status().is_success(), "status was {}", r.status());
    let body = body_text(r).await;
    assert!(
        body.contains("11061"),
        "cached row missing from body: {body}"
    );
}

#[tokio::test]
async fn delete_list_cache_fallback_rejects_when_secret_header_missing() {
    // The disconnect-after-expiry fallback
    // requires the per-process internal secret. Another caller can
    // send `Bearer garbage` plus a guessed user_id, but it can't guess
    // the 32 bytes of entropy.
    let td = TempDir::new().unwrap();
    let r = router()
        .with_state(test_state(&td))
        .oneshot(
            Request::builder()
                .method("DELETE")
                .uri("/api/account/list/anilist/cache?fallback_user_id=u7")
                .header("authorization", "Bearer not-a-real-bearer")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert!(!r.status().is_success());
}

#[tokio::test]
async fn delete_list_cache_fallback_rejects_when_secret_header_wrong() {
    let td = TempDir::new().unwrap();
    let r = router()
        .with_state(test_state(&td))
        .oneshot(
            Request::builder()
                .method("DELETE")
                .uri("/api/account/list/anilist/cache?fallback_user_id=u7")
                .header("authorization", "Bearer not-a-real-bearer")
                .header("x-ani-gui-internal-secret", "wrong-value")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert!(!r.status().is_success());
}

#[test]
fn me_failure_allows_fallback_for_a_tracker_rate_limit() {
    // A tracker's 429 on the profile read is the tracker refusing this
    // client for a while, as a 5xx is — not a word about the identity.
    // A disconnect during it must still clear the cache rows
    // docs/PRIVACY.md promises to drop, and a cached-list read must
    // still serve the cache, so the renderer's id stands in as it does
    // for an outage.
    assert!(me_failure_allows_renderer_fallback(
        &AniError::RateLimited {
            retry_after_secs: Some(60),
            refused_by: None
        }
    ));
    assert!(me_failure_allows_renderer_fallback(
        &AniError::RateLimited {
            retry_after_secs: None,
            refused_by: None
        }
    ));
}

// Clearing one cached row locally: its own file, so this one stays
// readable.
#[path = "account_forget_test.rs"]
mod forget;
