//! A build without the `flag-overrides` feature — a release — serves
//! no override route at all, and its launch flags are the file's.

use std::sync::Arc;

use axum::body::Body;
use axum::http::{Request, StatusCode};
use tempfile::TempDir;
use tower::ServiceExt;

use super::test_router;
use super::tests::test_app_state;

#[tokio::test]
async fn there_is_no_override_route() {
    let td = TempDir::new().expect("tempdir");
    let state = Arc::new(test_app_state(&td));
    for (method, uri, body) in [
        ("GET", "/api/flags/overrides", ""),
        (
            "PUT",
            "/api/flags/overrides/hero_airing_first",
            r#"{"value":true}"#,
        ),
    ] {
        let req = Request::builder()
            .method(method)
            .uri(uri)
            .header("content-type", "application/json")
            .body(Body::from(body))
            .expect("req");
        let response = test_router(state.clone())
            .oneshot(req)
            .await
            .expect("oneshot");
        assert_eq!(response.status(), StatusCode::NOT_FOUND, "{method} {uri}");
    }
}
