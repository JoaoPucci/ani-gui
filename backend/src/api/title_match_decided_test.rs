//! Title matches decided in one order and landing in another: a window
//! tries a write that failed again later, so a match it decided first
//! can arrive after one it decided since. The backend keeps the newest
//! decision under each stored key, whichever row's write it was.

use super::tests::{body_string, test_app_state};
use super::*;
use crate::commands::title_match_store::{stores_over, Decided};
use axum::body::Body;
use axum::http::Request;
use proptest::prelude::*;
use std::sync::Arc;
use tempfile::TempDir;
use tower::ServiceExt;

// Two rows of one show on one source, titled in different cases: the
// backend files both titles' matches under one key (`title_match_key`
// folds case and trims).
// The rows are on the first source the app ships, which the test does
// not name.
fn row_id(slug: &str) -> String {
    let source = crate::provider_set::ProviderSet::shipped().known()[0];
    crate::scraper::provider::ShowKey::new(source, slug).to_string()
}

fn row_a() -> String {
    row_id("demon-slayer-1")
}

fn row_b() -> String {
    row_id("demon-slayer-2")
}

/// A title-match read for `title` (form-encoded) and `cour`, for row A.
fn read_uri(title: &str, cour: u32) -> String {
    let show = url::form_urlencoded::byte_serialize(row_a().as_bytes()).collect::<String>();
    format!("/api/title-match?title={title}&cour={cour}&show_id={show}")
}

fn row(id: &str, title: &str) -> HistoryEntry {
    HistoryEntry {
        ep_no: "1".into(),
        id: id.into(),
        title: title.into(),
        watched_at: None,
        kitsu_id: None,
        own_number: false,
    }
}

fn router(td: &TempDir) -> Router {
    let state = test_app_state(td);
    crate::history::write_atomic(
        &state.history_path,
        &[row(&row_a(), "Demon Slayer"), row(&row_b(), "DEMON SLAYER")],
    )
    .expect("history");
    test_router(Arc::new(state))
}

async fn put(router: &Router, body: serde_json::Value) {
    let response = router
        .clone()
        .oneshot(
            Request::builder()
                .method("PUT")
                .uri("/api/title-match")
                .header("content-type", "application/json")
                .body(Body::from(body.to_string()))
                .expect("req"),
        )
        .await
        .expect("oneshot");
    assert_eq!(response.status(), StatusCode::NO_CONTENT);
}

fn decided_put(show_id: &str, title: &str, kitsu_id: &str, by: &str, n: u64) -> serde_json::Value {
    serde_json::json!({
        "title": title, "cour": 1, "kitsu_id": kitsu_id, "show_id": show_id,
        "decided": { "by": by, "n": n },
    })
}

async fn stored(router: &Router) -> String {
    let response = router
        .clone()
        .oneshot(
            Request::builder()
                .method("GET")
                .uri(read_uri("Demon+Slayer", 1))
                .body(Body::empty())
                .expect("req"),
        )
        .await
        .expect("oneshot");
    assert_eq!(response.status(), StatusCode::OK);
    body_string(response).await.trim().to_owned()
}

#[tokio::test]
async fn a_match_decided_before_the_stored_one_is_answered_and_not_stored() {
    let td = TempDir::new().expect("tempdir");
    let router = router(&td);

    put(
        &router,
        decided_put(&row_b(), "DEMON SLAYER", "41370", "w1", 2),
    )
    .await;
    put(
        &router,
        decided_put(&row_a(), "Demon Slayer", "7442", "w1", 1),
    )
    .await;

    assert_eq!(stored(&router).await, r#""41370""#);
}

#[tokio::test]
async fn the_stored_decision_tried_again_is_stored() {
    let td = TempDir::new().expect("tempdir");
    let router = router(&td);

    put(
        &router,
        decided_put(&row_a(), "Demon Slayer", "7442", "w1", 3),
    )
    .await;
    // Something else stored in between, by a write naming no decision,
    // which leaves the decision kept as it was.
    put(
        &router,
        serde_json::json!({
            "title": "Demon Slayer", "cour": 1, "kitsu_id": "41370", "show_id": row_a(),
        }),
    )
    .await;
    put(
        &router,
        decided_put(&row_a(), "Demon Slayer", "7442", "w1", 3),
    )
    .await;

    assert_eq!(stored(&router).await, r#""7442""#);
}

#[tokio::test]
async fn a_match_another_window_decided_is_stored_over_this_ones() {
    let td = TempDir::new().expect("tempdir");
    let router = router(&td);

    put(
        &router,
        decided_put(&row_a(), "Demon Slayer", "7442", "w1", 9),
    )
    .await;
    put(
        &router,
        decided_put(&row_b(), "DEMON SLAYER", "41370", "w2", 1),
    )
    .await;

    assert_eq!(stored(&router).await, r#""41370""#);
}

#[tokio::test]
async fn a_match_that_names_no_decision_is_stored_as_before() {
    let td = TempDir::new().expect("tempdir");
    let router = router(&td);

    put(
        &router,
        decided_put(&row_a(), "Demon Slayer", "7442", "w1", 9),
    )
    .await;
    put(
        &router,
        serde_json::json!({
            "title": "DEMON SLAYER", "cour": 1, "kitsu_id": "41370", "show_id": row_b(),
        }),
    )
    .await;

    assert_eq!(stored(&router).await, r#""41370""#);
}

#[tokio::test]
async fn a_decision_is_kept_apart_from_another_key() {
    let td = TempDir::new().expect("tempdir");
    let router = router(&td);

    put(
        &router,
        decided_put(&row_a(), "Demon Slayer", "7442", "w1", 5),
    )
    .await;
    put(
        &router,
        serde_json::json!({
            "title": "Demon Slayer", "cour": 2, "kitsu_id": "41370", "show_id": row_a(),
            "decided": { "by": "w1", "n": 1 },
        }),
    )
    .await;

    let response = router
        .clone()
        .oneshot(
            Request::builder()
                .method("GET")
                .uri(read_uri("Demon+Slayer", 2))
                .body(Body::empty())
                .expect("req"),
        )
        .await
        .expect("oneshot");
    assert_eq!(body_string(response).await.trim(), r#""41370""#);
}

#[tokio::test]
async fn a_match_for_a_title_no_row_carries_holds_no_decision_back() {
    let td = TempDir::new().expect("tempdir");
    let state = test_app_state(&td);
    let path = state.history_path.clone();
    crate::history::write_atomic(&path, &[row(&row_a(), "Demon Slayer")]).expect("history");
    let router = test_router(Arc::new(state));

    // No row carries "Kimetsu no Yaiba" yet: nothing is stored, and the
    // decision is not kept either.
    put(
        &router,
        decided_put(&row_a(), "Kimetsu no Yaiba", "7442", "w1", 5),
    )
    .await;
    crate::history::write_atomic(&path, &[row(&row_a(), "Kimetsu no Yaiba")]).expect("history");
    put(
        &router,
        decided_put(&row_a(), "Kimetsu no Yaiba", "41370", "w1", 3),
    )
    .await;

    let response = router
        .clone()
        .oneshot(
            Request::builder()
                .method("GET")
                .uri(read_uri("Kimetsu+no+Yaiba", 1))
                .body(Body::empty())
                .expect("req"),
        )
        .await
        .expect("oneshot");
    assert_eq!(body_string(response).await.trim(), r#""41370""#);
}

/// Turns the cache's table away for as long as `off` is set, so a write
/// to it fails.
fn cache_off(state: &AppState, off: bool) {
    let (from, to) = if off {
        ("meta_cache", "meta_cache_off")
    } else {
        ("meta_cache_off", "meta_cache")
    };
    state
        .cache_pool
        .get()
        .expect("conn")
        .execute(&format!("ALTER TABLE {from} RENAME TO {to}"), [])
        .expect("rename");
}

#[tokio::test]
async fn a_newer_decision_whose_write_failed_still_holds_an_older_one_back() {
    let td = TempDir::new().expect("tempdir");
    let state = test_app_state(&td);
    crate::history::write_atomic(
        &state.history_path,
        &[row(&row_a(), "Demon Slayer"), row(&row_b(), "DEMON SLAYER")],
    )
    .expect("history");
    let state = Arc::new(state);
    let router = test_router(Arc::clone(&state));

    // The newer decision's write fails, and is tried again later; the
    // older one's retry lands first.
    cache_off(&state, true);
    let response = router
        .clone()
        .oneshot(
            Request::builder()
                .method("PUT")
                .uri("/api/title-match")
                .header("content-type", "application/json")
                .body(Body::from(
                    decided_put(&row_b(), "DEMON SLAYER", "41370", "w1", 2).to_string(),
                ))
                .expect("req"),
        )
        .await
        .expect("oneshot");
    assert_ne!(response.status(), StatusCode::NO_CONTENT, "the write fails");
    cache_off(&state, false);
    put(
        &router,
        decided_put(&row_a(), "Demon Slayer", "7442", "w1", 1),
    )
    .await;

    assert_eq!(stored(&router).await, "null");
}

fn decided() -> impl Strategy<Value = Decided> {
    ("w[12]", 0u64..6).prop_map(|(by, n)| Decided { by, n })
}

proptest! {
    #[test]
    fn nothing_stored_takes_any_decision(incoming in decided()) {
        prop_assert!(stores_over(None, &incoming));
    }

    #[test]
    fn a_window_stores_over_its_own_decisions_only_from_the_same_place_on(
        stored in decided(),
        incoming in decided(),
    ) {
        let expected = stored.by != incoming.by || incoming.n >= stored.n;
        prop_assert_eq!(stores_over(Some(&stored), &incoming), expected);
    }
}
