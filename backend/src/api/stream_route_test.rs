//! The Diagnostics view of the direct route, in each flag state.

use std::sync::Arc;

use axum::body::Body;
use axum::http::{Request, StatusCode};
use serde_json::{json, Value};
use tempfile::TempDir;
use tower::ServiceExt;

use super::super::test_router;
use super::super::tests::{body_string, test_app_state};
use crate::app::AppState;
use crate::flags::store::Origin;
use crate::flags::FlagStore;

async fn send(router: &axum::Router, method: &str, uri: &str, _body: &str) -> (StatusCode, Value) {
    let req = Request::builder().method(method).uri(uri);
    let response = router
        .clone()
        .oneshot(req.body(Body::empty()).expect("req"))
        .await
        .expect("oneshot");
    let status = response.status();
    let text = body_string(response).await;
    (status, serde_json::from_str(&text).unwrap_or(Value::Null))
}

fn state_with(td: &TempDir, flags: FlagStore) -> Arc<AppState> {
    Arc::new(AppState {
        flags,
        providers: crate::provider_set::ProviderSet::shipped(),
        ..test_app_state(td)
    })
}

fn on_from(origin: Origin) -> FlagStore {
    let store = FlagStore::pending(crate::flags::DECLARED);
    let doc = crate::flags::resolve::parse_document(br#"{"flags":{"direct_route_first":true}}"#);
    store.settle(doc.as_ref(), origin);
    store
}

#[tokio::test]
async fn off_by_default_the_launch_walks_hianime_alone_and_has_counted_nothing() {
    // F0-1, F0-6
    let td = TempDir::new().expect("tempdir");
    let router = test_router(state_with(&td, FlagStore::fixed(crate::flags::DECLARED)));
    let (status, body) = send(&router, "GET", "/api/diagnostics/stream-route", "").await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(
        body,
        json!({
            "flag": { "name": "direct_route_first", "on": false, "origin": "defaults" },
            "order": ["hianime"],
            "counts": { "direct": 0, "fallback": 0, "unplaced": 0 },
        })
    );
}

#[tokio::test]
async fn on_the_launch_walks_the_direct_route_first_and_shows_its_counts() {
    let td = TempDir::new().expect("tempdir");
    let state = state_with(&td, on_from(Origin::File));
    crate::direct_route::counts::record(&state, crate::direct_route::counts::Ended::Direct);
    crate::direct_route::counts::record(&state, crate::direct_route::counts::Ended::Fallback);
    crate::direct_route::counts::record(&state, crate::direct_route::counts::Ended::Direct);
    let router = test_router(state);
    let (status, body) = send(&router, "GET", "/api/diagnostics/stream-route", "").await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(
        body,
        json!({
            "flag": { "name": "direct_route_first", "on": true, "origin": "file" },
            "order": ["megaplay", "hianime"],
            "counts": { "direct": 2, "fallback": 1, "unplaced": 0 },
        })
    );
}

#[cfg(feature = "flag-overrides")]
#[tokio::test]
async fn an_overridden_flag_names_the_override_as_its_origin() {
    // The flag's own origin, not the launch's: an override of
    // `direct_route_first` laid over a file that leaves it off is what
    // turned the route on, and the panel says so.
    let td = TempDir::new().expect("tempdir");
    let store = FlagStore::pending(crate::flags::DECLARED);
    assert!(store.adopt(
        [(crate::direct_route::DIRECT_ROUTE_FIRST.name, true)]
            .into_iter()
            .collect()
    ));
    let doc = crate::flags::resolve::parse_document(br#"{"flags":{}}"#);
    assert!(store.settle(doc.as_ref(), Origin::File));
    let router = test_router(state_with(&td, store));
    let (status, body) = send(&router, "GET", "/api/diagnostics/stream-route", "").await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(
        body["flag"],
        json!({ "name": "direct_route_first", "on": true, "origin": "override" })
    );
    assert_eq!(body["order"], json!(["megaplay", "hianime"]));
}
