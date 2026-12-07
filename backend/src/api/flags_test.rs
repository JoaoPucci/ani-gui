//! `GET /api/flags` hands the renderer the resolved flags and whether
//! the launch refresh has settled them, without waiting for it.

use std::sync::Arc;

use axum::body::Body;
use axum::http::{Request, StatusCode};
use tempfile::TempDir;
use tower::ServiceExt;

use super::test_router;
use super::tests::{body_string, test_app_state};
use crate::app::AppState;
use crate::flags::store::{Origin, SETTLE_LIMIT};
use crate::flags::test_decls::TEST_DECLS;
use crate::flags::FlagStore;

async fn get_flags(state: AppState) -> (StatusCode, serde_json::Value) {
    let router = test_router(Arc::new(state));
    let response = router
        .oneshot(
            Request::builder()
                .method("GET")
                .uri("/api/flags")
                .body(Body::empty())
                .expect("req"),
        )
        .await
        .expect("oneshot");
    let status = response.status();
    let body = body_string(response).await;
    (
        status,
        serde_json::from_str(&body).unwrap_or(serde_json::Value::Null),
    )
}

#[tokio::test]
async fn the_route_returns_the_decided_flags_and_their_origin() {
    let td = TempDir::new().expect("tempdir");
    let state = AppState {
        flags: FlagStore::fixed(TEST_DECLS),
        ..test_app_state(&td)
    };
    let (status, body) = get_flags(state).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(
        body,
        serde_json::json!({
            "origin": "defaults",
            "flags": { "test_a": false, "test_b": false }
        })
    );
}

#[tokio::test(start_paused = true)]
async fn the_route_waits_for_the_decision() {
    let td = TempDir::new().expect("tempdir");
    let store = FlagStore::pending(TEST_DECLS);
    let state = AppState {
        flags: store.clone(),
        ..test_app_state(&td)
    };
    tokio::spawn(async move {
        tokio::time::sleep(std::time::Duration::from_millis(800)).await;
        let doc = crate::flags::resolve::parse_document(br#"{"flags":{"test_a":true}}"#);
        store.settle(doc.as_ref(), Origin::File);
    });
    let (status, body) = get_flags(state).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["origin"], serde_json::json!("file"));
    assert_eq!(body["flags"]["test_a"], serde_json::json!(true));
}

#[tokio::test(start_paused = true)]
async fn the_route_never_waits_past_the_stores_limit() {
    let td = TempDir::new().expect("tempdir");
    let state = AppState {
        flags: FlagStore::pending(TEST_DECLS),
        ..test_app_state(&td)
    };
    let started = tokio::time::Instant::now();
    let (status, body) = get_flags(state).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["origin"], serde_json::json!("defaults"));
    assert!(started.elapsed() <= SETTLE_LIMIT + std::time::Duration::from_millis(100));
}

/// A release declares the home hero's airing preference and the video
/// sources' rollout switch, both off by default. A test-run build (the
/// `test-run-key` feature) declares the probe the end-to-end suite
/// drives as well, off too.
#[tokio::test]
async fn the_shipped_build_declares_its_flags_off() {
    let td = TempDir::new().expect("tempdir");
    let (status, body) = get_flags(test_app_state(&td)).await;
    assert_eq!(status, StatusCode::OK);
    let expected = if cfg!(feature = "test-run-key") {
        serde_json::json!({
            "hero_airing_first": false,
            "test_run_probe": false,
            "video_sources": false
        })
    } else {
        serde_json::json!({ "hero_airing_first": false, "video_sources": false })
    };
    assert_eq!(body["flags"], expected);
}
