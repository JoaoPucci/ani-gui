//! A handoff's watch the history refused, sent back by its token: on
//! every platform, with the watch kept as a handoff keeps it.

use std::sync::Arc;

use axum::body::Body;
use axum::http::Request;
use tempfile::TempDir;
use tower::ServiceExt;

use super::tests::{body_string, test_app_state};
use super::*;
use crate::commands::play_native_record::Watch;
use crate::commands::unsaved_watch::{keep, Unsaved};

/// The watch of The Show's episode 2 under its Kitsu entry, kept as a
/// handoff that began at `requested` keeps it.
fn kept(state: &AppState, requested: crate::history::guard::Epoch) -> String {
    keep(
        &state.history_path,
        Unsaved {
            watch: Watch {
                show_id: crate::history::neutral::key("77"),
                title: "The Show".into(),
                ep_no: "2".into(),
            },
            kitsu_id: None,
            card: None,
            requested,
            first_asked: crate::history::now_ms(),
        },
    )
}

async fn ask(state: &Arc<AppState>, method: &str, uri: &str) -> (StatusCode, String) {
    let response = test_router(Arc::clone(state))
        .oneshot(
            Request::builder()
                .method(method)
                .uri(uri)
                .body(Body::empty())
                .expect("req"),
        )
        .await
        .expect("oneshot");
    (response.status(), body_string(response).await)
}

#[tokio::test]
async fn a_kept_watch_is_tried_until_the_history_takes_it_and_then_answers_saved() {
    let td = TempDir::new().expect("tempdir");
    let state = Arc::new(test_app_state(&td));
    let token = kept(&state, crate::history::guard::epoch(&state.history_path));
    let uri = format!("/api/play/unsaved-watch/{token}");
    // Every write of the history refused: a folder at the name its new
    // copy is written under, on every system.
    let refused = state.history_path.with_file_name("history.new");
    std::fs::create_dir_all(refused.join("inside")).expect("the folder");

    let (status, body) = ask(&state, "POST", &uri).await;
    assert_eq!(status, StatusCode::INTERNAL_SERVER_ERROR, "{body}");
    assert!(body.contains("error.io.generic"), "{body}");

    std::fs::remove_dir_all(&refused).expect("writes allowed");
    let (status, body) = ask(&state, "POST", &uri).await;
    assert_eq!(status, StatusCode::NO_CONTENT, "{body}");
    let rows = crate::history::read_all(&state.history_path).expect("history");
    assert_eq!(rows.len(), 1, "{rows:?}");
    assert_eq!(rows[0].ep_no, "2");

    // A try whose answer was lost is sent again: the watch is saved,
    // and the answer says so rather than that nothing is kept.
    let (status, body) = ask(&state, "POST", &uri).await;
    assert_eq!(status, StatusCode::NO_CONTENT, "{body}");
}

#[tokio::test]
async fn a_kept_watch_of_a_show_removed_since_its_handoff_is_not_written_back() {
    let td = TempDir::new().expect("tempdir");
    let state = Arc::new(test_app_state(&td));
    std::fs::write(&state.history_path, "1\tkitsu:77\tThe Show\tkitsu:77\n").expect("the row");
    let token = kept(&state, crate::history::guard::epoch(&state.history_path));
    let (status, _) = ask(&state, "DELETE", "/api/history/kitsu%3A77").await;
    assert!(status.is_success(), "{status}");

    let (status, body) = ask(&state, "POST", &format!("/api/play/unsaved-watch/{token}")).await;
    assert_eq!(status, StatusCode::NO_CONTENT, "{body}");
    assert_eq!(
        crate::history::read_all(&state.history_path).expect("history"),
        []
    );
}

#[tokio::test]
async fn a_kept_watch_of_a_kitsu_page_removed_since_its_handoff_is_not_written_back() {
    let td = TempDir::new().expect("tempdir");
    let state = Arc::new(test_app_state(&td));
    std::fs::write(&state.history_path, "1\tkitsu:77\tThe Show\tkitsu:77\n").expect("the row");
    // The play resolved under another key than the row's, asked from
    // the page of Kitsu entry 77, its id as a request may pad it.
    let token = keep(
        &state.history_path,
        Unsaved {
            watch: Watch {
                show_id: "prov:the-show".into(),
                title: "The Show".into(),
                ep_no: "2".into(),
            },
            kitsu_id: Some(" 77 ".into()),
            card: None,
            requested: crate::history::guard::epoch(&state.history_path),
            first_asked: crate::history::now_ms(),
        },
    );
    let (status, _) = ask(&state, "DELETE", "/api/history/kitsu%3A77").await;
    assert!(status.is_success(), "{status}");

    let (status, body) = ask(&state, "POST", &format!("/api/play/unsaved-watch/{token}")).await;
    assert_eq!(status, StatusCode::NO_CONTENT, "{body}");
    assert_eq!(
        crate::history::read_all(&state.history_path).expect("history"),
        []
    );
}

#[tokio::test]
async fn a_kept_watch_of_a_history_cleared_since_its_handoff_is_not_written_back() {
    let td = TempDir::new().expect("tempdir");
    let state = Arc::new(test_app_state(&td));
    std::fs::write(&state.history_path, "1\tkitsu:77\tThe Show\tkitsu:77\n").expect("the row");
    let token = kept(&state, crate::history::guard::epoch(&state.history_path));
    let (status, _) = ask(&state, "DELETE", "/api/history").await;
    assert!(status.is_success(), "{status}");

    let (status, body) = ask(&state, "POST", &format!("/api/play/unsaved-watch/{token}")).await;
    assert_eq!(status, StatusCode::NO_CONTENT, "{body}");
    assert_eq!(
        crate::history::read_all(&state.history_path).expect("history"),
        []
    );
}

#[tokio::test]
async fn an_older_watch_landing_after_the_handoff_does_not_stand_over_its_retry() {
    let td = TempDir::new().expect("tempdir");
    let state = Arc::new(test_app_state(&td));
    let token = kept(&state, crate::history::guard::epoch(&state.history_path));
    // An older watch of the show, its try still out when the handoff's
    // write failed, lands after it.
    let landed_at = crate::history::now_ms() + 5;
    crate::history::guard::hold(&state.history_path, |held| {
        held.upsert(crate::history::HistoryEntry {
            ep_no: "1".into(),
            id: "kitsu:77".into(),
            title: "The Show".into(),
            watched_at: Some(landed_at),
            kitsu_id: Some("77".into()),
            own_number: true,
        })
    })
    .expect("the older row");

    // The renderer saw it land, and its tries ask from then.
    let response = test_router(Arc::clone(&state))
        .oneshot(
            Request::builder()
                .method("POST")
                .uri(format!("/api/play/unsaved-watch/{token}"))
                .header("content-type", "application/json")
                .body(Body::from(format!(r#"{{"asked_at":{landed_at}}}"#)))
                .expect("req"),
        )
        .await
        .expect("oneshot");
    assert_eq!(response.status(), StatusCode::NO_CONTENT);
    let rows = crate::history::read_all(&state.history_path).expect("history");
    assert_eq!(rows.len(), 1, "{rows:?}");
    assert_eq!(rows[0].ep_no, "2", "{rows:?}");
}

#[tokio::test]
async fn a_retry_whose_body_cannot_be_read_is_refused_and_its_watch_kept() {
    let td = TempDir::new().expect("tempdir");
    let state = Arc::new(test_app_state(&td));
    let token = kept(&state, crate::history::guard::epoch(&state.history_path));
    let uri = format!("/api/play/unsaved-watch/{token}");
    // A moment the backend cannot read is not taken for no moment: the
    // try would ask from the handoff's, and an older watch landed since
    // would stand over it.
    let response = test_router(Arc::clone(&state))
        .oneshot(
            Request::builder()
                .method("POST")
                .uri(&uri)
                .header("content-type", "application/json")
                .body(Body::from(r#"{"asked_at":"#))
                .expect("req"),
        )
        .await
        .expect("oneshot");
    assert_eq!(response.status(), StatusCode::BAD_REQUEST);
    assert!(body_string(response)
        .await
        .contains(crate::i18n::keys::REQUEST_INVALID_BODY));
    assert_eq!(
        crate::history::read_all(&state.history_path).expect("history"),
        []
    );

    let (status, body) = ask(&state, "POST", &uri).await;
    assert_eq!(status, StatusCode::NO_CONTENT, "{body}");
    assert_eq!(
        crate::history::read_all(&state.history_path)
            .expect("history")
            .len(),
        1
    );
}

#[test]
fn a_handoff_answers_its_token_or_an_empty_object() {
    let body = |unsaved| serde_json::to_string(&handoff::handed_off(unsaved).1 .0).expect("json");
    assert_eq!(body(None), "{}");
    assert_eq!(body(Some("t-1".into())), r#"{"unsaved_watch":"t-1"}"#);
}
