//! `GET /api/play/source?session=<id>`, in a build with the
//! `flag-overrides` feature: where a session's stream came from, as the
//! player of a debug build names it, and the audio the session plays.

use std::sync::Arc;

use axum::body::Body;
use axum::http::{Request, StatusCode};
use serde_json::{json, Value};
use tempfile::TempDir;
use tower::ServiceExt;

use super::test_router;
use super::tests::{body_string, test_app_state};
use crate::app::AppState;
use crate::commands::play_origin::PlayOrigin;
use crate::commands::session::{create_session_with_kind, CreateSessionArgs};
use crate::proxy::MediaKind;

async fn get(state: &Arc<AppState>, uri: &str) -> (StatusCode, Value) {
    let req = Request::builder()
        .method("GET")
        .uri(uri)
        .body(Body::empty())
        .expect("req");
    let response = test_router(state.clone())
        .oneshot(req)
        .await
        .expect("oneshot");
    let status = response.status();
    let text = body_string(response).await;
    (status, serde_json::from_str(&text).unwrap_or(Value::Null))
}

/// A session opened in `mode` on a stream from `origin`.
fn session(state: &AppState, mode: &str, origin: Option<PlayOrigin>) -> String {
    let args = CreateSessionArgs {
        upstream_url: "https://cdn.example/x/master.m3u8".into(),
        referer: String::new(),
        subtitles: Vec::new(),
        audio: crate::scraper::audio_track::Wanted::for_mode(mode),
        origin,
    };
    create_session_with_kind(state, &args, MediaKind::Hls)
        .expect("session")
        .session_id
}

#[tokio::test]
async fn a_session_names_the_site_server_and_host_its_stream_came_from_and_its_audio() {
    let td = TempDir::new().expect("tempdir");
    let state = Arc::new(test_app_state(&td));
    let id = session(
        &state,
        "dub",
        Some(PlayOrigin {
            site: "hianime".into(),
            server: Some("HD-1".into()),
            host: Some("zokoanime.video".into()),
        }),
    );
    let (status, body) = get(&state, &format!("/api/play/source?session={id}")).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(
        body,
        json!({
            "origin": { "site": "hianime", "server": "HD-1", "host": "zokoanime.video" },
            "audio": "dub"
        })
    );

    let id = session(
        &state,
        "sub",
        Some(PlayOrigin {
            site: "megaplay".into(),
            server: None,
            host: None,
        }),
    );
    let (status, body) = get(&state, &format!("/api/play/source?session={id}")).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(
        body,
        json!({ "origin": { "site": "megaplay" }, "audio": "sub" })
    );
}

/// A session the play could not say the origin of (a replay of a row
/// kept before the field) says so, beside its audio.
#[tokio::test]
async fn a_session_with_no_origin_answers_none() {
    let td = TempDir::new().expect("tempdir");
    let state = Arc::new(test_app_state(&td));
    let id = session(&state, "sub", None);
    let (status, body) = get(&state, &format!("/api/play/source?session={id}")).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body, json!({ "origin": null, "audio": "sub" }));
}

/// A session the backend does not hold — gone, or never opened — and
/// an id that is none are not found: the player then names nothing.
#[tokio::test]
async fn a_session_the_backend_does_not_hold_is_not_found() {
    let td = TempDir::new().expect("tempdir");
    let state = Arc::new(test_app_state(&td));
    let unknown = crate::proxy::SessionId::new().as_string();
    for uri in [
        format!("/api/play/source?session={unknown}"),
        "/api/play/source?session=not-a-session".to_string(),
        "/api/play/source".to_string(),
    ] {
        let (status, _) = get(&state, &uri).await;
        assert_eq!(status, StatusCode::NOT_FOUND, "{uri}");
    }
}
