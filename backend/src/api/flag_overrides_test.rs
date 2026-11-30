//! `GET /api/flags/overrides` and `PUT /api/flags/overrides/:name`:
//! every declared flag with its value, where it came from, what Default
//! gives and the overrides, and a save that waits for the next launch.

use std::sync::Arc;

use axum::body::Body;
use axum::http::{Request, StatusCode};
use serde_json::{json, Value};
use tempfile::TempDir;
use tower::ServiceExt;

use super::test_router;
use super::tests::{body_string, test_app_state};
use crate::app::AppState;
use crate::flags::overrides::{read, write, Overrides};
use crate::flags::resolve::parse_document;
use crate::flags::store::Origin;
use crate::flags::test_decls::{A, B, TEST_DECLS};
use crate::flags::FlagStore;

async fn call(
    state: &Arc<AppState>,
    method: &str,
    uri: &str,
    body: Option<Value>,
) -> (StatusCode, Value) {
    let req = Request::builder().method(method).uri(uri);
    let req = match body {
        Some(b) => req
            .header("content-type", "application/json")
            .body(Body::from(b.to_string())),
        None => req.body(Body::empty()),
    }
    .expect("req");
    let response = test_router(state.clone())
        .oneshot(req)
        .await
        .expect("oneshot");
    let status = response.status();
    let text = body_string(response).await;
    (status, serde_json::from_str(&text).unwrap_or(Value::Null))
}

/// A launch whose file turned `test_a` on, with `test_b` overridden on
/// and the overrides file at `td`.
fn launched(td: &TempDir) -> (Arc<AppState>, std::path::PathBuf) {
    let path = td.path().join("flag-overrides.json");
    let saved: Overrides = [(B, true)].into_iter().collect();
    write(&path, &saved).expect("write");
    let store = FlagStore::pending(TEST_DECLS).with_overrides_file(Some(path.clone()));
    assert!(store.adopt(saved));
    let doc = parse_document(br#"{"flags":{"test_a":true}}"#).expect("doc");
    assert!(store.settle(Some(&doc), Origin::File));
    let state = AppState {
        flags: store,
        ..test_app_state(td)
    };
    (Arc::new(state), path)
}

#[tokio::test]
async fn the_view_names_every_flag_its_value_its_default_and_its_overrides() {
    let td = TempDir::new().expect("tempdir");
    let (state, _) = launched(&td);
    let (status, body) = call(&state, "GET", "/api/flags/overrides", None).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(
        body,
        json!({ "flags": [
            { "name": "test_a", "value": true, "origin": "file", "base": true,
              "base_origin": "file", "launch": null, "saved": null },
            { "name": "test_b", "value": true, "origin": "override", "base": false,
              "base_origin": "file", "launch": true, "saved": true }
        ]})
    );
}

#[tokio::test]
async fn a_switch_is_saved_for_the_next_launch_and_this_one_stays() {
    let td = TempDir::new().expect("tempdir");
    let (state, path) = launched(&td);
    let (status, body) = call(
        &state,
        "PUT",
        "/api/flags/overrides/test_a",
        Some(json!({ "value": false })),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let a = &body["flags"][0];
    assert_eq!(a["saved"], json!(false));
    assert_eq!(a["launch"], Value::Null);
    assert_eq!(a["value"], json!(true));
    assert_eq!(a["origin"], json!("file"));

    let (_, body) = call(
        &state,
        "PUT",
        "/api/flags/overrides/test_b",
        Some(json!({ "value": null })),
    )
    .await;
    let b = &body["flags"][1];
    assert_eq!(b["saved"], Value::Null);
    assert_eq!(b["launch"], json!(true));
    assert_eq!(b["value"], json!(true));
    let want: Overrides = [(A, false)].into_iter().collect();
    assert_eq!(read(&path, TEST_DECLS), want);

    let (_, again) = call(&state, "GET", "/api/flags/overrides", None).await;
    assert_eq!(again, body);
}

#[tokio::test]
async fn the_launch_flags_and_the_hero_view_carry_the_override() {
    let td = TempDir::new().expect("tempdir");
    let (state, _) = launched(&td);
    let (_, flags) = call(&state, "GET", "/api/flags", None).await;
    assert_eq!(
        flags,
        json!({ "origin": "file", "flags": { "test_a": true, "test_b": true } })
    );
}

#[tokio::test]
async fn the_hero_view_names_an_override_as_its_origin() {
    let td = TempDir::new().expect("tempdir");
    let path = td.path().join("flag-overrides.json");
    let store = FlagStore::pending(crate::flags::DECLARED).with_overrides_file(Some(path));
    let name = crate::hero::HERO_AIRING_FIRST.name;
    assert!(store.adopt([(name, true)].into_iter().collect()));
    assert!(store.settle(None, Origin::Defaults));
    let state = Arc::new(AppState {
        flags: store,
        ..test_app_state(&td)
    });
    let (status, body) = call(&state, "GET", "/api/home/hero/walk", None).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(
        body["flag"],
        json!({ "name": name, "on": true, "origin": "override" })
    );
}

#[tokio::test]
async fn a_save_for_no_such_flag_or_a_body_it_cannot_read_is_refused() {
    let td = TempDir::new().expect("tempdir");
    let (state, path) = launched(&td);
    let before = std::fs::read(&path).expect("read");
    for (uri, body) in [
        ("/api/flags/overrides/nobody", json!({ "value": true })),
        ("/api/flags/overrides/test_a", json!({ "value": "on" })),
        ("/api/flags/overrides/test_a", json!({ "valeu": true })),
        ("/api/flags/overrides/test_a", json!([true])),
        ("/api/flags/overrides/test_a", json!({})),
    ] {
        let (status, err) = call(&state, "PUT", uri, Some(body.clone())).await;
        assert_eq!(status, StatusCode::BAD_REQUEST, "{uri} {body}");
        assert_eq!(
            err["key"],
            json!("error.request.invalid_body"),
            "{uri} {body}"
        );
    }
    assert_eq!(std::fs::read(&path).expect("read"), before);
}

#[tokio::test]
async fn a_save_with_nowhere_to_go_is_an_error() {
    let td = TempDir::new().expect("tempdir");
    let state = Arc::new(AppState {
        flags: FlagStore::fixed(TEST_DECLS),
        ..test_app_state(&td)
    });
    let (status, _) = call(
        &state,
        "PUT",
        "/api/flags/overrides/test_a",
        Some(json!({ "value": true })),
    )
    .await;
    assert!(status.is_server_error(), "{status}");
    let (_, err) = call(
        &state,
        "PUT",
        "/api/flags/overrides/test_a",
        Some(json!({ "value": null })),
    )
    .await;
    assert_eq!(err["key"], json!("error.io.generic"));
    let (status, body) = call(&state, "GET", "/api/flags/overrides", None).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["flags"][0]["saved"], Value::Null);
}
