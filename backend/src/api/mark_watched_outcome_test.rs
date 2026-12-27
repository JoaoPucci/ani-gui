//! What mark-watched answers when its watch does not reach the history.
//!
//! Since the player's open became the one write of a watch, the route
//! answering 204 whatever happened left a lost watch invisible: the
//! renderer could neither try again nor tell the viewer, and Continue
//! and Next went on from the episode before. A watch the history could
//! not take is an error, keyed as every other failure to write a file
//! the app keeps is, and the history is left as it was.

use std::sync::Arc;

use axum::body::Body;
use axum::http::Request;
use tempfile::TempDir;
use tower::ServiceExt;

use super::tests::{body_string, test_app_state};
use super::*;
use crate::commands::play_resolution_cache::{cache_key, put, CachedResolution};

/// The play the renderer marks.
const PLAY: &str = r#"{"title":"The Show","episode":"4","mode":"sub"}"#;

/// The row the history holds before the play.
const KEPT: &str = "3\tkitsu:12\tAnother Show\n";

/// A profile whose history holds [`KEPT`], with the play of The Show's
/// episode 4 resolved under the show key `show_id`.
fn resolved(td: &TempDir, show_id: &str) -> AppState {
    let state = test_app_state(td);
    std::fs::write(&state.history_path, KEPT).expect("the rows");
    put(
        &state.cache_pool,
        &cache_key("The Show", "sub", "4", None, None, None),
        &CachedResolution {
            upstream_url: "https://video.example/720p.mp4".into(),
            referer: String::new(),
            media_kind: crate::proxy::MediaKind::Mp4,
            show_id: show_id.into(),
            show_title: "The Show".into(),
            resolved_slot: Some(4),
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
    state
}

/// Every write of the history refused: a folder stands at the name its
/// new copy is written under, on every system.
fn refuse_writes(state: &AppState) {
    let sidecar = state.history_path.with_file_name("history.new");
    std::fs::create_dir_all(sidecar.join("inside")).expect("the folder");
}

async fn mark(state: AppState) -> (StatusCode, String) {
    mark_with(state, PLAY.to_owned()).await
}

async fn mark_with(state: AppState, body: String) -> (StatusCode, String) {
    let response = test_router(Arc::new(state))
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
    (response.status(), body_string(response).await)
}

/// A provider's show key, and a play in the video sources, whose row
/// is keyed by its Kitsu entry: both rows go through the history's
/// write.
fn show_ids() -> [String; 2] {
    let provider = format!(
        "{}:the-show-77",
        crate::sources::registry::legacy_walk()[0].label()
    );
    [provider, crate::history::neutral::key("77")]
}

#[tokio::test]
async fn a_watch_the_history_could_not_take_is_an_error() {
    for show_id in show_ids() {
        let td = TempDir::new().expect("tempdir");
        let state = resolved(&td, &show_id);
        let path = state.history_path.clone();
        refuse_writes(&state);
        let (status, body) = mark(state).await;
        assert_eq!(
            status,
            StatusCode::INTERNAL_SERVER_ERROR,
            "{show_id}: {body}"
        );
        assert!(body.contains("error.io.generic"), "{show_id}: {body}");
        assert_eq!(
            std::fs::read_to_string(&path).expect("the history"),
            KEPT,
            "{show_id}: the rows"
        );
    }
}

#[tokio::test]
async fn a_watch_whose_resolution_could_not_be_read_is_an_error() {
    let td = TempDir::new().expect("tempdir");
    let state = resolved(&td, &show_ids()[0]);
    let path = state.history_path.clone();
    state
        .cache_pool
        .get()
        .expect("a connection")
        .execute("DROP TABLE meta_cache", [])
        .expect("the cache gone");
    let (status, body) = mark(state).await;
    assert_eq!(status, StatusCode::INTERNAL_SERVER_ERROR, "{body}");
    assert!(body.contains("error.cache.generic"), "{body}");
    assert_eq!(std::fs::read_to_string(&path).expect("the history"), KEPT);
}

/// [`PLAY`] tried again: the moment its first try was asked, in the
/// history's milliseconds, sent with every try.
fn retried(first_asked: i64) -> String {
    format!(r#"{{"title":"The Show","episode":"4","mode":"sub","asked_at":{first_asked}}}"#)
}

/// The history holding The Show's row under `show_id` at episode 6,
/// watched at `at` from the Kitsu entry `kitsu` — under a provider's
/// key, a sibling entry sharing the row, as a season's other cour does.
fn watched_row(show_id: &str, at: i64, kitsu: &str) -> String {
    format!("6\t{show_id}\tThe Show\t{at}\tkitsu:{kitsu}\n")
}

#[tokio::test]
async fn a_retry_asked_before_a_newer_watch_of_its_row_leaves_that_watch() {
    // Each try is a request of its own, so the moment the history's
    // guard compares is the try's: a watch recorded between the first
    // try and this one — a handoff, a sibling entry's play, a backend
    // that restarted meanwhile — is behind it. The first try's moment
    // is not.
    let first_asked = crate::history::now_ms() - 60_000;
    for (show_id, kitsu) in show_ids().into_iter().zip(["78", "77"]) {
        let td = TempDir::new().expect("tempdir");
        let state = resolved(&td, &show_id);
        let path = state.history_path.clone();
        let newer = watched_row(&show_id, first_asked + 30_000, kitsu);
        std::fs::write(&path, &newer).expect("the rows");
        let (status, body) = mark_with(state, retried(first_asked)).await;
        assert_eq!(status, StatusCode::NO_CONTENT, "{show_id}: {body}");
        assert_eq!(
            std::fs::read_to_string(&path).expect("the history"),
            newer,
            "{show_id}: the newer watch stands"
        );
    }
}

#[tokio::test]
async fn a_retry_asked_after_its_row_was_last_watched_records_the_watch() {
    let first_asked = crate::history::now_ms() - 60_000;
    for (show_id, kitsu) in show_ids().into_iter().zip(["78", "77"]) {
        let td = TempDir::new().expect("tempdir");
        let state = resolved(&td, &show_id);
        let path = state.history_path.clone();
        std::fs::write(&path, watched_row(&show_id, first_asked - 30_000, kitsu))
            .expect("the rows");
        let (status, body) = mark_with(state, retried(first_asked)).await;
        assert_eq!(status, StatusCode::NO_CONTENT, "{show_id}: {body}");
        let rows = crate::history::read_all(&path).expect("the history");
        assert_eq!(rows.len(), 1, "{show_id}: {rows:?}");
        assert_eq!(rows[0].ep_no, "4", "{show_id}: {rows:?}");
        assert_eq!(rows[0].watched_at, Some(first_asked), "{show_id}: {rows:?}");
    }
}

#[tokio::test]
async fn a_watch_naming_a_moment_the_history_cannot_hold_records_it_at_now() {
    for (show_id, asked_at) in show_ids().into_iter().zip([-5_i64, 123]) {
        let td = TempDir::new().expect("tempdir");
        let state = resolved(&td, &show_id);
        let path = state.history_path.clone();
        let before = crate::history::now_ms();
        let (status, body) = mark_with(state, retried(asked_at)).await;
        assert_eq!(status, StatusCode::NO_CONTENT, "{show_id}: {body}");
        let rows = crate::history::read_all(&path).expect("the history");
        let row = rows.iter().find(|r| r.id == show_id).expect("the row");
        assert_eq!(row.ep_no, "4", "{show_id}: {rows:?}");
        assert_eq!(row.title, "The Show", "{show_id}: {rows:?}");
        assert!(
            row.watched_at.is_some_and(|at| at >= before),
            "{show_id}: {rows:?}"
        );
    }
}
