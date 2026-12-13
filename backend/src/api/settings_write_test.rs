//! Saving the settings through the route the settings page calls, with
//! what an earlier run left beside the file.

use super::tests::{body_string, test_app_state};
use super::*;
use axum::body::Body;
use axum::http::Request;
use std::sync::Arc;
use tempfile::TempDir;
use tower::ServiceExt;

use crate::whole_file_cases as cases;

async fn put_settings(state: AppState, cfg: &crate::config::Config) -> Response {
    test_router(Arc::new(state))
        .oneshot(
            Request::builder()
                .method("PUT")
                .uri("/api/settings")
                .header("content-type", "application/json")
                .body(Body::from(serde_json::to_vec(cfg).expect("json")))
                .expect("req"),
        )
        .await
        .expect("oneshot")
}

/// A `config.toml.new` a write cut short left, then made read-only by
/// a copy from read-only media or a restore, no longer answers every
/// save with "Couldn't save.".
#[tokio::test]
async fn a_save_goes_through_past_a_read_only_leftover() {
    let td = TempDir::new().expect("tempdir");
    let state = test_app_state(&td);
    let config = state.config_path.clone();
    cases::stale_read_only(&cases::sidecar(&config, ".new"));
    let dubbed = crate::config::Config {
        mode: "dub".into(),
        ..crate::config::Config::default()
    };

    assert_eq!(
        put_settings(state, &dubbed).await.status(),
        StatusCode::NO_CONTENT
    );

    assert_eq!(crate::config::read_config(&config).expect("read"), dubbed);
    assert!(!cases::sidecar(&config, ".new").exists());
}

/// A save that cannot land answers the I/O key the settings page turns
/// into its "couldn't be read or saved" copy, and leaves nothing beside
/// the file.
#[tokio::test]
async fn a_save_that_cannot_land_answers_io_and_leaves_nothing_behind() {
    let td = TempDir::new().expect("tempdir");
    let state = test_app_state(&td);
    let config = state.config_path.clone();
    cases::folder_at(&config);

    let response = put_settings(state, &crate::config::Config::default()).await;

    assert_eq!(response.status(), StatusCode::INTERNAL_SERVER_ERROR);
    let body = body_string(response).await;
    let envelope: serde_json::Value = serde_json::from_str(&body).expect("json");
    assert_eq!(envelope["kind"], serde_json::json!("io"), "{body}");

    assert!(!cases::sidecar(&config, ".new").exists());
}
