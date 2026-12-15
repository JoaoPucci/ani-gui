//! The settings write and the rule that some source stays on: a save
//! that would switch off every source this build can use is refused
//! with a stable key, whatever the page does, and only in the video
//! sources' mode.

use std::sync::Arc;

use axum::body::Body;
use axum::http::{Request, StatusCode};
use tower::ServiceExt;

use super::tests::body_string;
use crate::app::AppState;
use crate::config::{read_config, write_config, Config};
use crate::offer::mode::decided;
use crate::offer::testing::{state_providing, NOWHERE};
use crate::provider_set::ProviderSet;
use crate::scratch::Scratch;
use crate::sources::by_number::testing::StoodIn;
use crate::sources::registry::{SourceId, ORDER};
use crate::sources::Addressing;

/// A state with the switch `on` or off, a site stood in for each
/// source asked by number when `sites`, and `off` switched off in its
/// settings file.
fn state(on: bool, sites: bool, off: &[SourceId]) -> Scratch<Arc<AppState>> {
    let mut providers = ProviderSet::for_tests();
    if sites {
        for id in ORDER
            .iter()
            .filter(|id| id.descriptor().addressing == Addressing::ByTrackerNumber)
        {
            providers = providers.with_site(*id, Arc::new(StoodIn::holding(1, [1])));
        }
    }
    let state = state_providing(NOWHERE, decided(on), providers);
    write_config(&state.config_path, &config(off)).expect("settings written");
    state
}

fn config(off: &[SourceId]) -> Config {
    Config {
        sources_off: off.iter().map(|id| id.label().to_string()).collect(),
        ..Config::default()
    }
}

async fn put(state: &Arc<AppState>, cfg: &Config) -> (StatusCode, String) {
    let response = super::test_router(Arc::clone(state))
        .oneshot(
            Request::builder()
                .method("PUT")
                .uri("/api/settings")
                .header("content-type", "application/json")
                .body(Body::from(serde_json::to_vec(cfg).expect("json")))
                .expect("req"),
        )
        .await
        .expect("oneshot");
    let status = response.status();
    (status, body_string(response).await)
}

/// The source listed last: the one with a list of its own, which a
/// test build can always build.
fn last() -> SourceId {
    ORDER[ORDER.len() - 1]
}

#[tokio::test]
async fn a_save_switching_off_the_last_usable_source_is_refused_with_its_key() {
    let state = state(true, false, &[]);

    let (status, body) = put(&state, &config(&[last()])).await;

    assert_eq!(status, StatusCode::CONFLICT, "{body}");
    let envelope: serde_json::Value = serde_json::from_str(&body).expect("json");
    assert_eq!(envelope["key"], "error.settings.sources_all_off", "{body}");
    assert_eq!(envelope["kind"], "sources_all_off", "{body}");
    // Nothing was written.
    assert_eq!(read_config(&state.config_path).expect("read"), config(&[]));
}

#[tokio::test]
async fn with_every_source_usable_only_the_save_leaving_none_on_is_refused() {
    let state = state(true, true, &[]);

    let (status, body) = put(&state, &config(&ORDER[..ORDER.len() - 1])).await;
    assert_eq!(status, StatusCode::NO_CONTENT, "{body}");

    let (status, body) = put(&state, &config(ORDER)).await;
    assert_eq!(status, StatusCode::CONFLICT, "{body}");
    assert_eq!(
        read_config(&state.config_path).expect("read"),
        config(&ORDER[..ORDER.len() - 1])
    );
}

#[tokio::test]
async fn a_file_already_written_with_none_on_still_saves_every_other_setting() {
    let state = state(true, true, ORDER);
    let dubbed = Config {
        mode: "dub".into(),
        ..config(ORDER)
    };

    let (status, body) = put(&state, &dubbed).await;

    assert_eq!(status, StatusCode::NO_CONTENT, "{body}");
    assert_eq!(read_config(&state.config_path).expect("read"), dubbed);
}

#[tokio::test]
async fn with_the_switch_off_the_list_is_saved_as_sent() {
    let state = state(false, false, &[]);

    let (status, body) = put(&state, &config(&[last()])).await;

    assert_eq!(status, StatusCode::NO_CONTENT, "{body}");
    assert_eq!(
        read_config(&state.config_path).expect("read"),
        config(&[last()])
    );
}
