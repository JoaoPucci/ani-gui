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
    let response = test_router(Arc::new(state))
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/play/mark-watched")
                .header("content-type", "application/json")
                .body(Body::from(PLAY))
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
