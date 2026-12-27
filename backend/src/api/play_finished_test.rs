//! Finishing a file that holds two episodes: with the switch on and a
//! source keeping show 1's first file as holding its second, the watch
//! is recorded at 2 and the answer names it; with nothing kept, or the
//! switch off, nothing is recorded and nothing named.

use std::sync::Arc;

use axum::body::Body;
use axum::http::{Request, StatusCode};
use axum::Router;
use http_body_util::BodyExt;
use serde_json::{json, Value};
use tower::ServiceExt;

use crate::api::play_routes::tests::{history, kitsu, seated, Holding};
use crate::api::test_router;
use crate::app::AppState;
use crate::sources::facts::ShowScope;
use crate::sources::joins::{self, Join};
use crate::sources::registry::ORDER;
use crate::sources::Audio;

const PLAY: &str = r#"{"title":"Show 1","episode":"1","mode":"sub","kitsu_id":"1","episode_count":2,"subtype":"TV","year":1998,"locale":""}"#;

/// The finish of [`PLAY`]'s file, as the player asks it: with how far
/// the file goes, as its session said.
const FINISHED: &str = r#"{"title":"Show 1","episode":"1","mode":"sub","kitsu_id":"1","episode_count":2,"subtype":"TV","year":1998,"locale":"","covers":2}"#;

const ONE_TWO: Join = Join {
    first: 1,
    last: 2,
    secs: 2_868,
    split: 1_440,
};

async fn post(router: &Router, uri: &str, body: &str) -> (StatusCode, Value) {
    let request = Request::builder()
        .method("POST")
        .uri(uri)
        .header("content-type", "application/json")
        .body(Body::from(body.to_owned()))
        .expect("a request");
    let response = router.clone().oneshot(request).await.expect("an answer");
    let status = response.status();
    let bytes = response
        .into_body()
        .collect()
        .await
        .expect("the body")
        .to_bytes();
    (
        status,
        serde_json::from_slice(&bytes).unwrap_or(Value::Null),
    )
}

fn joined(state: &AppState, audio: Audio) {
    joins::record(
        &state.cache_pool,
        &ShowScope::new(ORDER[0], "1", audio),
        ONE_TWO,
    );
}

#[tokio::test]
async fn finishing_a_file_that_holds_the_next_episode_records_the_watch_at_it() {
    let kitsu = kitsu().await;
    let seated = seated(&kitsu, true, &Holding::everything());
    joined(&seated.state, Audio::Sub);
    let app = test_router(Arc::clone(&seated.state));
    let (status, played) = post(&app, "/api/play", PLAY).await;
    assert_eq!(status, StatusCode::OK, "{played}");
    assert_eq!(played["covers_to"], 2, "{played}");
    let started = history(&seated.state);
    assert_eq!(started[0].ep_no, "1");
    assert_eq!(started[0].watched_at, None);

    let (status, finished) = post(&app, "/api/play/finished", FINISHED).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(finished, json!({ "marked": 2 }));
    let rows = history(&seated.state);
    assert_eq!(rows.len(), 1, "{rows:?}");
    assert_eq!(rows[0].ep_no, "2");
    assert!(rows[0].watched_at.is_some());
}

#[tokio::test]
async fn finishing_a_file_of_one_episode_records_nothing_and_names_nothing() {
    let kitsu = kitsu().await;
    let seated = seated(&kitsu, true, &Holding::everything());
    // Kept for the dub: the subtitled file is another.
    joined(&seated.state, Audio::Dub);
    let app = test_router(Arc::clone(&seated.state));
    let (_, played) = post(&app, "/api/play", PLAY).await;
    assert!(played.get("covers_to").is_none(), "{played}");
    let before = history(&seated.state);
    let (status, finished) = post(&app, "/api/play/finished", PLAY).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(finished, json!({ "marked": null }));
    assert_eq!(history(&seated.state), before);
}

#[tokio::test]
async fn with_the_switch_off_finishing_records_nothing_and_the_play_says_nothing_new() {
    let kitsu = kitsu().await;
    let seated = seated(&kitsu, false, &Holding::everything());
    joined(&seated.state, Audio::Sub);
    let app = test_router(Arc::clone(&seated.state));
    let (_, played) = post(&app, "/api/play", PLAY).await;
    assert!(played.get("covers_to").is_none(), "{played}");
    let before = std::fs::read(&seated.state.history_path).ok();
    let (status, finished) = post(&app, "/api/play/finished", PLAY).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(finished, json!({ "marked": null }));
    assert_eq!(std::fs::read(&seated.state.history_path).ok(), before);
}

#[tokio::test]
async fn an_extra_or_a_play_naming_no_entry_records_nothing() {
    let kitsu = kitsu().await;
    let seated = seated(&kitsu, true, &Holding::everything());
    joined(&seated.state, Audio::Sub);
    let app = test_router(Arc::clone(&seated.state));
    for asked in [
        r#"{"title":"Show 1","episode":"1.5","mode":"sub","kitsu_id":"1","locale":""}"#,
        r#"{"title":"Show 1","episode":"1","mode":"sub","locale":""}"#,
    ] {
        let (status, finished) = post(&app, "/api/play/finished", asked).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(finished, json!({ "marked": null }), "{asked}");
    }
    assert!(std::fs::read_to_string(&seated.state.history_path)
        .unwrap_or_default()
        .is_empty());
}

#[tokio::test]
async fn a_finish_with_nothing_to_record_from_is_not_on_record() {
    // A source keeps the file as joined, but no play of it left the
    // row a watch is recorded from: nothing is recorded, the trackers
    // are told nothing, and the renderer is told the watch is lost, as
    // mark-watched tells it.
    let kitsu = kitsu().await;
    let seated = seated(&kitsu, true, &Holding::everything());
    joined(&seated.state, Audio::Sub);
    let app = test_router(Arc::clone(&seated.state));
    let (status, finished) = post(&app, "/api/play/finished", FINISHED).await;
    assert_eq!(status, StatusCode::NOT_FOUND, "{finished}");
    assert_eq!(finished["key"], "error.play.not_on_record", "{finished}");
    assert!(std::fs::read_to_string(&seated.state.history_path)
        .unwrap_or_default()
        .is_empty());
}

#[tokio::test]
async fn finishing_a_file_whose_play_said_nothing_more_records_nothing_though_another_source_joins_it(
) {
    // Another source keeps 1 and 2 as one file; the file this play
    // served is not that one, and its session said so.
    let kitsu = kitsu().await;
    let seated = seated(&kitsu, true, &Holding::everything());
    joins::record(
        &seated.state.cache_pool,
        &ShowScope::new(ORDER[1], "1", Audio::Sub),
        ONE_TWO,
    );
    let app = test_router(Arc::clone(&seated.state));
    let (_, played) = post(&app, "/api/play", PLAY).await;
    assert!(played.get("covers_to").is_none(), "{played}");
    let before = history(&seated.state);
    let (status, finished) = post(&app, "/api/play/finished", PLAY).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(finished, json!({ "marked": null }));
    assert_eq!(history(&seated.state), before);
}

#[tokio::test]
async fn finishing_records_only_the_last_episode_a_kept_file_of_the_episode_holds() {
    // The player says its file goes to 3: no source keeps such a file.
    let kitsu = kitsu().await;
    let seated = seated(&kitsu, true, &Holding::everything());
    joined(&seated.state, Audio::Sub);
    let app = test_router(Arc::clone(&seated.state));
    let _ = post(&app, "/api/play", PLAY).await;
    let before = history(&seated.state);
    let three = FINISHED.replace(r#""covers":2"#, r#""covers":3"#);
    let (_, finished) = post(&app, "/api/play/finished", &three).await;
    assert_eq!(finished, json!({ "marked": null }));
    assert_eq!(history(&seated.state), before);
}

#[tokio::test]
async fn a_finish_the_history_could_not_take_is_an_error_and_names_nothing() {
    // The watch at the file's last episode does not reach the history:
    // the renderer is told, so it can try again and tell the viewer,
    // rather than a `null` that reads as a file of one episode.
    let kitsu = kitsu().await;
    let seated = seated(&kitsu, true, &Holding::everything());
    joined(&seated.state, Audio::Sub);
    let app = test_router(Arc::clone(&seated.state));
    let (status, played) = post(&app, "/api/play", PLAY).await;
    assert_eq!(status, StatusCode::OK, "{played}");
    let before = history(&seated.state);
    let sidecar = seated.state.history_path.with_file_name("history.new");
    std::fs::create_dir_all(sidecar.join("inside")).expect("the folder");
    let (status, finished) = post(&app, "/api/play/finished", FINISHED).await;
    assert_eq!(status, StatusCode::INTERNAL_SERVER_ERROR, "{finished}");
    assert_eq!(finished["key"], "error.io.generic", "{finished}");
    assert_eq!(history(&seated.state), before);
}

#[tokio::test]
async fn with_the_switch_on_a_mark_of_a_play_with_no_record_is_not_on_record() {
    // The video sources' key for the play holds no row: no play of it
    // was resolved, or its row is gone.
    let kitsu = kitsu().await;
    let seated = seated(&kitsu, true, &Holding::everything());
    let app = test_router(Arc::clone(&seated.state));
    let (status, marked) = post(&app, "/api/play/mark-watched", PLAY).await;
    assert_eq!(status, StatusCode::NOT_FOUND, "{marked}");
    assert_eq!(marked["key"], "error.play.not_on_record", "{marked}");
    assert!(std::fs::read_to_string(&seated.state.history_path)
        .unwrap_or_default()
        .is_empty());
}

#[tokio::test]
async fn a_finish_tried_again_leaves_a_watch_recorded_since_its_first_try() {
    // The play's own watch went down at episode 1; the finish's first
    // try failed, and a watch of the row asked for since — a handoff, a
    // sibling entry's play — moved it on. The retry, naming the moment
    // the finish was asked, does not put the row back.
    let kitsu = kitsu().await;
    let seated = seated(&kitsu, true, &Holding::everything());
    joined(&seated.state, Audio::Sub);
    let app = test_router(Arc::clone(&seated.state));
    let (status, played) = post(&app, "/api/play", PLAY).await;
    assert_eq!(status, StatusCode::OK, "{played}");
    let first_asked = crate::history::now_ms() - 60_000;
    let mut rows = history(&seated.state);
    rows[0].ep_no = "5".into();
    rows[0].watched_at = Some(first_asked + 30_000);
    crate::history::write_atomic(&seated.state.history_path, &rows).expect("the newer watch");
    let retried = FINISHED.replace(
        r#""covers":2"#,
        &format!(r#""covers":2,"asked_at":{first_asked}"#),
    );
    let (status, _) = post(&app, "/api/play/finished", &retried).await;
    assert_eq!(status, StatusCode::OK);
    let after = history(&seated.state);
    assert_eq!(after.len(), 1, "{after:?}");
    assert_eq!(after[0].ep_no, "5", "{after:?}");
    assert_eq!(after[0].watched_at, Some(first_asked + 30_000));
}
