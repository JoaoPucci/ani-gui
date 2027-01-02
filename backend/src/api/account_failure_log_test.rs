//! What the backend's log says when a tracker write the renderer asked
//! for fails: one warning naming the tracker, the stage the write got
//! to and the error's key, and never the bearer it was sent with. The
//! renderer only tells the viewer the save failed; without this line a
//! failed save left nothing to read afterwards.

use super::*;
use crate::default_log::Captured;
use axum::body::Body;
use axum::http::Request;
use std::future::Future;
use tempfile::TempDir;
use tower::ServiceExt;

/// A bearer that must never reach the log.
const BEARER: &str = "secret-bearer-7f3a";

/// The Kitsu entry of a show Kitsu maps to AniList media 159322 and to
/// no MyAnimeList id, so resolving it asks AniList nothing.
const ANILIST_ONLY: &str = r#"{
    "data": { "id": "46903", "type": "anime", "attributes": { "canonicalTitle": "Bleach" } },
    "included": [{
        "id": "1",
        "type": "mappings",
        "attributes": { "externalSite": "anilist/anime", "externalId": "159322" }
    }]
}"#;

/// Run `f` on a fresh runtime with the app's default filter writing to
/// a capture; the warnings a failed tracker request logged.
fn failures_logged<F: Future>(f: impl FnOnce() -> F) -> Vec<String> {
    let captured = Captured::default();
    let subscriber = tracing_subscriber::fmt()
        .with_env_filter(tracing_subscriber::EnvFilter::new(
            crate::DEFAULT_LOG_FILTER,
        ))
        .with_ansi(false)
        .without_time()
        .with_writer(captured.clone())
        .finish();
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .expect("runtime");
    // See `anilist_gate_test.rs`: a second dispatcher kept alive makes
    // every callsite registration ask this test's subscriber too.
    let _second = tracing::Dispatch::new(tracing_subscriber::registry());
    tracing::subscriber::with_default(subscriber, || {
        tracing::callsite::rebuild_interest_cache();
        runtime.block_on(f());
    });
    let text = captured.text();
    assert!(
        !text.contains(BEARER),
        "the bearer reached the log:\n{text}"
    );
    text.lines()
        .filter(|l| l.contains("tracker request failed"))
        .map(str::to_owned)
        .collect()
}

/// App state whose Kitsu answers from `kitsu_uri` and whose trackers
/// are out of reach, as they are for a user with no network.
fn state(td: &TempDir, kitsu_uri: &str) -> Arc<AppState> {
    Arc::new(AppState {
        secret: crate::proxy::AppSecret::random(),
        sessions: crate::proxy::SessionTable::new(),
        proxy_http: crate::offline::client(),
        host_budget: crate::proxy::host_budget::HostBudget::fresh(),
        meta_http: crate::offline::client(),
        proxy_origin: crate::proxy::ProxyOrigin::new("127.0.0.1", 12_345),
        bundled_bin: None,
        legacy_sweep: crate::legacy_script::SweepReport::default(),
        history_path: td.path().join("history"),
        providers: crate::provider_set::ProviderSet::for_tests(),
        image_cache_dir: td.path().join("images"),
        cache_pool: crate::cache::open_in_memory().expect("in-mem pool"),
        kitsu: crate::meta::kitsu::KitsuClient::with_base(crate::offline::client(), kitsu_uri),
        config_path: td.path().join("config.toml"),
        state_dir: td.path().join("state"),
        internal_secret: crate::account::InternalSecret::from_hex_for_test("dead").unwrap(),
        mal_refresh: crate::meta::mal_user::MalRefreshState::new(),
        account_write_locks: crate::commands::account::AccountWriteLocks::new(),
        availability_refreshes: crate::commands::availability_refresh::AvailabilityRefreshes::new(),
        ids_reads: crate::commands::IdsReads::new(),
        detail_reads: crate::commands::DetailReads::new(),
        fill_lookups: crate::commands::FillLookups::new(),
        flags: crate::flags::FlagStore::fixed(crate::flags::DECLARED),
    })
}

/// A Kitsu that answers the show's entry with `status` and `body`.
async fn kitsu(status: u16, body: &str) -> wiremock::MockServer {
    use wiremock::matchers::{method, path};
    let server = wiremock::MockServer::start().await;
    wiremock::Mock::given(method("GET"))
        .and(path("/anime/46903"))
        .respond_with(wiremock::ResponseTemplate::new(status).set_body_string(body))
        .mount(&server)
        .await;
    server
}

/// Send `request` through the account routes over `state`; the status
/// it answered with.
async fn send(state: Arc<AppState>, request: Request<Body>) -> axum::http::StatusCode {
    router()
        .with_state(state)
        .oneshot(request)
        .await
        .expect("answered")
        .status()
}

fn progress(body: &str) -> Request<Body> {
    Request::builder()
        .method("POST")
        .uri("/api/account/update/anilist")
        .header("content-type", "application/json")
        .header("authorization", format!("Bearer {BEARER}"))
        .body(Body::from(body.to_owned()))
        .unwrap()
}

#[test]
fn a_progress_write_that_cannot_read_the_tracker_says_so_at_the_read_stage() {
    let lines = failures_logged(|| async {
        let td = TempDir::new().unwrap();
        let kitsu = kitsu(200, ANILIST_ONLY).await;
        let status = send(
            state(&td, &kitsu.uri()),
            progress(r#"{"kitsu_id":"46903","progress":1}"#),
        )
        .await;
        assert!(!status.is_success(), "the write failed: {status}");
    });
    assert_eq!(
        lines.len(),
        1,
        "one warning for the failed write: {lines:?}"
    );
    let line = &lines[0];
    assert!(line.contains("WARN"), "{line}");
    assert!(line.contains(r#"provider="anilist""#), "{line}");
    assert!(line.contains(r#"operation="progress""#), "{line}");
    assert!(line.contains(r#"stage="read""#), "{line}");
    assert!(
        line.contains(r#"error="error.network.unreachable""#),
        "{line}"
    );
}

#[test]
fn a_progress_write_whose_show_kitsu_cannot_resolve_says_so_at_the_resolve_stage() {
    let lines = failures_logged(|| async {
        let td = TempDir::new().unwrap();
        let kitsu = kitsu(500, "").await;
        let status = send(
            state(&td, &kitsu.uri()),
            progress(r#"{"kitsu_id":"46903","progress":1}"#),
        )
        .await;
        assert!(!status.is_success(), "the write failed: {status}");
    });
    assert_eq!(
        lines.len(),
        1,
        "one warning for the failed write: {lines:?}"
    );
    assert!(lines[0].contains(r#"stage="resolve""#), "{}", lines[0]);
    assert!(lines[0].contains(r#"provider="anilist""#), "{}", lines[0]);
}

#[test]
fn a_progress_write_the_route_refuses_says_so_at_the_request_stage() {
    let lines = failures_logged(|| async {
        let td = TempDir::new().unwrap();
        let kitsu = kitsu(200, ANILIST_ONLY).await;
        let status = send(
            state(&td, &kitsu.uri()),
            progress(r#"{"kitsu_id":"not-an-id","progress":1}"#),
        )
        .await;
        assert!(!status.is_success(), "the write failed: {status}");
    });
    assert_eq!(
        lines.len(),
        1,
        "one warning for the refused write: {lines:?}"
    );
    assert!(lines[0].contains(r#"stage="request""#), "{}", lines[0]);
    assert!(
        lines[0].contains(&format!(
            r#"error="{}""#,
            crate::i18n::keys::REQUEST_INVALID_KITSU_ID
        )),
        "{}",
        lines[0]
    );
}

/// A request to `uri` with `method`, the bearer and a JSON `body`.
fn with_bearer(method: &str, uri: &str, body: &str) -> Request<Body> {
    Request::builder()
        .method(method)
        .uri(uri)
        .header("content-type", "application/json")
        .header("authorization", format!("Bearer {BEARER}"))
        .body(Body::from(body.to_owned()))
        .unwrap()
}

/// The one warning `request` leaves when the tracker is out of reach.
fn warning_for(request: Request<Body>) -> String {
    let lines = failures_logged(|| async {
        let td = TempDir::new().unwrap();
        let kitsu = kitsu(200, ANILIST_ONLY).await;
        let status = send(state(&td, &kitsu.uri()), request).await;
        assert!(!status.is_success(), "the request failed: {status}");
    });
    assert_eq!(
        lines.len(),
        1,
        "one warning for the failed request: {lines:?}"
    );
    let line = lines.into_iter().next().unwrap();
    assert!(line.contains(r#"provider="anilist""#), "{line}");
    assert!(
        line.contains(r#"error="error.network.unreachable""#),
        "{line}"
    );
    line
}

#[test]
fn a_list_editor_save_that_fails_says_so_at_the_write_stage() {
    let line = warning_for(with_bearer(
        "POST",
        "/api/account/set/anilist",
        r#"{"kitsu_id":"46903","status":"watching","progress":3}"#,
    ));
    assert!(line.contains(r#"operation="set""#), "{line}");
    assert!(line.contains(r#"stage="write""#), "{line}");
}

#[test]
fn an_entry_read_that_fails_says_so_at_the_read_stage() {
    let line = warning_for(with_bearer(
        "GET",
        "/api/account/entry/anilist?kitsu_id=46903",
        "",
    ));
    assert!(line.contains(r#"operation="entry""#), "{line}");
    assert!(line.contains(r#"stage="read""#), "{line}");
}

#[test]
fn a_removal_that_fails_says_so_at_the_write_stage() {
    let line = warning_for(with_bearer(
        "DELETE",
        "/api/account/entry/anilist?kitsu_id=46903",
        "",
    ));
    assert!(line.contains(r#"operation="remove""#), "{line}");
    assert!(line.contains(r#"stage="write""#), "{line}");
}

#[test]
fn a_list_read_that_fails_says_so_at_the_owner_stage() {
    let line = warning_for(with_bearer("POST", "/api/account/list/anilist", "{}"));
    assert!(line.contains(r#"operation="list""#), "{line}");
    assert!(line.contains(r#"stage="owner""#), "{line}");
}

#[test]
fn a_profile_read_that_fails_says_so_at_the_read_stage() {
    let line = warning_for(with_bearer("POST", "/api/account/me/anilist", "{}"));
    assert!(line.contains(r#"operation="profile""#), "{line}");
    assert!(line.contains(r#"stage="read""#), "{line}");
}

/// A write the tracker rejected, confirmed by a read the tracker refused
/// the bearer for: the route answers with the read's refusal, so the
/// line names the confirming read, not the write it confirmed.
#[test]
fn a_rejected_write_whose_confirming_read_fails_says_so_at_the_confirm_stage() {
    use crate::account::provider::{EntryUpdate, ProviderKind, ProviderMediaId, Tokens};
    use crate::commands::account_absent::update_unless_absent;
    use crate::commands::account_failure::{enter, logged, Stage};
    use wiremock::matchers::{body_string_contains, method};
    let lines = failures_logged(|| async {
        let anilist = wiremock::MockServer::start().await;
        wiremock::Mock::given(method("POST"))
            .and(body_string_contains("SaveMediaListEntry"))
            .respond_with(wiremock::ResponseTemplate::new(400).set_body_string(
                r#"{"data":null,"errors":[{"message":"validation","status":400}]}"#,
            ))
            .mount(&anilist)
            .await;
        wiremock::Mock::given(method("POST"))
            .respond_with(wiremock::ResponseTemplate::new(401))
            .mount(&anilist)
            .await;
        let provider = crate::meta::anilist_user::AniListProvider::with_bases(
            reqwest::Client::new(),
            anilist.uri(),
            "http://unused-token".to_string(),
        );
        let tokens = Tokens {
            access_token: BEARER.into(),
            refresh_token: None,
            expires_at_epoch_s: i64::MAX,
        };
        let written = logged(ProviderKind::AniList, "set", async {
            enter(Stage::Write);
            update_unless_absent(
                &provider,
                &tokens,
                ProviderMediaId(159_322),
                EntryUpdate {
                    progress_episodes: Some(1),
                    ..Default::default()
                },
            )
            .await
        })
        .await;
        assert!(
            matches!(written, Err(crate::error::AniError::InvalidToken)),
            "{written:?}"
        );
    });
    assert_eq!(lines.len(), 1, "{lines:?}");
    let line = &lines[0];
    assert!(line.contains(r#"stage="confirm""#), "{line}");
    assert!(
        line.contains(r#"error="error.stream.invalid_token""#),
        "{line}"
    );
}

/// The one warning `request` leaves, whatever its tracker and error.
fn the_warning(request: Request<Body>) -> String {
    let lines = failures_logged(|| async {
        let td = TempDir::new().unwrap();
        let kitsu = kitsu(200, ANILIST_ONLY).await;
        let status = send(state(&td, &kitsu.uri()), request).await;
        assert!(!status.is_success(), "the request failed: {status}");
    });
    assert_eq!(lines.len(), 1, "one warning: {lines:?}");
    lines.into_iter().next().unwrap()
}

#[test]
fn a_renewal_that_fails_says_so_at_the_token_stage() {
    // The refresh token is the secret here, and the log must not hold it.
    let line = the_warning(with_bearer(
        "POST",
        "/api/account/refresh/mal",
        &format!(r#"{{"refresh_token":"{BEARER}"}}"#),
    ));
    assert!(line.contains(r#"provider="mal""#), "{line}");
    assert!(line.contains(r#"operation="renewal""#), "{line}");
    assert!(line.contains(r#"stage="token""#), "{line}");
}

#[test]
fn a_sign_in_whose_code_exchange_fails_says_so_at_the_token_stage() {
    let verifier = "v".repeat(43);
    let line = the_warning(with_bearer(
        "POST",
        "/api/account/exchange-code/anilist",
        &format!(
            r#"{{"code":"{BEARER}","pkce":{{"verifier":"{verifier}","challenge":"{verifier}","method":"plain"}}}}"#
        ),
    ));
    assert!(line.contains(r#"provider="anilist""#), "{line}");
    assert!(line.contains(r#"operation="sign_in""#), "{line}");
    assert!(line.contains(r#"stage="token""#), "{line}");
}

#[test]
fn a_cached_list_read_whose_owner_cannot_be_named_says_so_at_the_owner_stage() {
    let line = the_warning(with_bearer("GET", "/api/account/list/anilist/cached", ""));
    assert!(line.contains(r#"provider="anilist""#), "{line}");
    assert!(line.contains(r#"operation="cached_list""#), "{line}");
    assert!(line.contains(r#"stage="owner""#), "{line}");
}

#[test]
fn a_disconnect_whose_owner_cannot_be_named_says_so_at_the_owner_stage() {
    let line = the_warning(with_bearer("DELETE", "/api/account/list/anilist/cache", ""));
    assert!(line.contains(r#"provider="anilist""#), "{line}");
    assert!(line.contains(r#"operation="disconnect""#), "{line}");
    assert!(line.contains(r#"stage="owner""#), "{line}");
}

#[test]
fn forgetting_a_cached_row_whose_show_cannot_resolve_says_so_at_the_resolve_stage() {
    let lines = failures_logged(|| async {
        let td = TempDir::new().unwrap();
        let kitsu = kitsu(500, "").await;
        let request = Request::builder()
            .method("DELETE")
            .uri("/api/account/entry/anilist/cached?kitsu_id=46903&user_id=u1")
            .header(crate::account::INTERNAL_SECRET_HEADER, "dead")
            .body(Body::empty())
            .unwrap();
        let status = send(state(&td, &kitsu.uri()), request).await;
        assert!(!status.is_success(), "the request failed: {status}");
    });
    assert_eq!(lines.len(), 1, "{lines:?}");
    let line = &lines[0];
    assert!(line.contains(r#"provider="anilist""#), "{line}");
    assert!(line.contains(r#"operation="forget""#), "{line}");
    assert!(line.contains(r#"stage="resolve""#), "{line}");
}

/// The Kitsu entry of a show Kitsu maps to MyAnimeList anime 52991 and
/// to no AniList id, so resolving it asks AniList nothing.
const MAL_ONLY: &str = r#"{
    "data": { "id": "46903", "type": "anime", "attributes": { "canonicalTitle": "Frieren" } },
    "included": [{
        "id": "2",
        "type": "mappings",
        "attributes": { "externalSite": "myanimelist/anime", "externalId": "52991" }
    }]
}"#;

/// What the renderer is answered for a progress write to `provider`
/// whose tracker is out of reach, Kitsu answering with `kitsu_body`:
/// the status, and the error key of the envelope.
fn unreached_answer(provider: &str, kitsu_body: &'static str) -> (u16, String) {
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .expect("runtime");
    runtime.block_on(async {
        let td = TempDir::new().unwrap();
        let kitsu = kitsu(200, kitsu_body).await;
        let request = with_bearer(
            "POST",
            &format!("/api/account/update/{provider}"),
            r#"{"kitsu_id":"46903","progress":5}"#,
        );
        let response = router()
            .with_state(state(&td, &kitsu.uri()))
            .oneshot(request)
            .await
            .expect("answered");
        let status = response.status().as_u16();
        let body = axum::body::to_bytes(response.into_body(), usize::MAX)
            .await
            .expect("body");
        let envelope: serde_json::Value = serde_json::from_slice(&body).expect("an envelope");
        (
            status,
            envelope["key"].as_str().unwrap_or_default().to_owned(),
        )
    })
}

/// A progress write cut off before the tracker answered reaches the
/// renderer as the key it reads as a dropped connection
/// (`frontend/src/lib/account/connection-drop.ts`), and tries again for
/// about a minute; any other key is reported at once. A transport
/// failure answered under another key would end the retry unseen.
#[test]
fn a_progress_write_whose_tracker_cannot_be_reached_answers_the_not_reached_key() {
    for (provider, kitsu_body) in [("anilist", ANILIST_ONLY), ("mal", MAL_ONLY)] {
        let (status, key) = unreached_answer(provider, kitsu_body);
        assert_eq!(status, 503, "{provider}: {key}");
        assert_eq!(key, crate::i18n::keys::NETWORK_UNREACHABLE, "{provider}");
    }
}
