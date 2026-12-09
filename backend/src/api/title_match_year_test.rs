//! Title matches keyed by the year the row names, and asked by the
//! row the title is from, through the routes.

use super::tests::{body_string, test_app_state};
use super::*;
use axum::body::Body;
use axum::http::Request;
use std::sync::Arc;
use tempfile::TempDir;
use tower::ServiceExt;

const TITLE: &str = "JoJo's Bizarre Adventure";
const ROW_2000: &str = "hianime:jojos-bizarre-adventure-2000-5182";
const ROW_2012: &str = "hianime:jojos-bizarre-adventure-2012-9";

fn row(id: &str) -> HistoryEntry {
    HistoryEntry {
        ep_no: "1".into(),
        id: id.into(),
        title: TITLE.into(),
        watched_at: None,
        kitsu_id: None,
        own_number: true,
    }
}

fn state(td: &TempDir) -> AppState {
    let state = test_app_state(td);
    crate::history::write_atomic(&state.history_path, &[row(ROW_2000), row(ROW_2012)])
        .expect("history");
    state
}

/// A guess put for the title of the row `show_id`. The renderer names
/// the row, and the backend reads whose title it is from the row's key.
async fn put(router: &Router, show_id: &str, year: u32, kitsu_id: &str) {
    let body = serde_json::json!({
        "title": TITLE, "cour": 1, "kitsu_id": kitsu_id, "show_id": show_id, "year": year,
    });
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

async fn get(router: &Router, show_id: &str, year: Option<u32>) -> serde_json::Value {
    let show = url::form_urlencoded::byte_serialize(show_id.as_bytes()).collect::<String>();
    let mut uri =
        format!("/api/title-match?title=JoJo%27s+Bizarre+Adventure&cour=1&show_id={show}");
    if let Some(y) = year {
        uri.push_str(&format!("&year={y}"));
    }
    let response = router
        .clone()
        .oneshot(
            Request::builder()
                .uri(uri)
                .body(Body::empty())
                .expect("req"),
        )
        .await
        .expect("oneshot");
    assert_eq!(response.status(), StatusCode::OK);
    serde_json::from_str(&body_string(response).await).expect("json")
}

#[tokio::test]
async fn rows_titled_alike_keep_the_guess_their_year_named() {
    let td = TempDir::new().expect("tempdir");
    let router = test_router(Arc::new(state(&td)));
    put(&router, ROW_2000, 2000, "7730").await;
    put(&router, ROW_2012, 2012, "7158").await;
    assert_eq!(get(&router, ROW_2000, Some(2000)).await, "7730");
    assert_eq!(get(&router, ROW_2012, Some(2012)).await, "7158");
    assert_eq!(
        get(&router, ROW_2000, None).await,
        serde_json::Value::Null,
        "a row naming no year reads neither"
    );
}

#[tokio::test]
async fn removing_a_row_takes_the_guess_its_year_keyed() {
    let td = TempDir::new().expect("tempdir");
    let state = Arc::new(state(&td));
    let router = test_router(state.clone());
    put(&router, ROW_2000, 2000, "7730").await;
    put(&router, ROW_2012, 2012, "7158").await;
    assert!(crate::commands::history::history_delete(&state, ROW_2000).expect("delete"));
    assert_eq!(
        get(&router, ROW_2000, Some(2000)).await,
        serde_json::Value::Null
    );
    assert_eq!(
        get(&router, ROW_2012, Some(2012)).await,
        "7158",
        "the other row's guess stays"
    );
}

#[tokio::test]
async fn a_guess_is_read_by_rows_of_the_source_its_row_is_from() {
    // The same title on a row whose key names no source is another
    // title: its guess is kept apart.
    let td = TempDir::new().expect("tempdir");
    let router = test_router(Arc::new(state(&td)));
    put(&router, ROW_2000, 2000, "7730").await;
    assert_eq!(get(&router, ROW_2000, Some(2000)).await, "7730");
    let unlabeled = ROW_2000.split_once(':').map_or(ROW_2000, |(_, slug)| slug);
    assert_eq!(
        get(&router, unlabeled, Some(2000)).await,
        serde_json::Value::Null
    );
}
