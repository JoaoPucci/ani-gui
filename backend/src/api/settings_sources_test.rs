//! The settings write and the rule that some source stays on: a save
//! that would switch off every source this build can use is refused
//! with a stable key, whatever the page does, and only in the video
//! sources' mode. The rule is checked against the file as the save
//! before it left it, two saves at once taking turns.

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

/// Two saves at once take turns, each reading the settings inside its
/// turn. A save made while another holds the turn does nothing until
/// that one has written and let go, and then checks what it sends
/// against what that one wrote.
///
/// The file starts with every source off, as a save made with the
/// switch off can leave it. The first save takes the turn the way a
/// save does, from a thread, and only once the second save has had
/// `HELD_FOR` to run does it switch the last source back on and let
/// go. The second sends every source off again: against the first
/// save's file that leaves none on and is refused; against the file as
/// it started it would change nothing and go through. So a second save
/// that writes before its turn shows in the file while the turn is
/// held, and one that reads before its turn is not refused.
///
/// That the second save is still waiting can only be seen as its not
/// having answered within `HELD_FOR`. Nothing it does before asking
/// for its turn waits (the launch's mode is decided, checked first),
/// so with nothing holding it back it answers within milliseconds.
/// Holding the turn longer never fails the case; only a save that
/// reads or writes outside its turn does.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_save_made_while_another_holds_the_turn_waits_and_checks_what_that_one_wrote() {
    const HELD_FOR: std::time::Duration = std::time::Duration::from_millis(500);
    let state = state(true, true, ORDER);
    let path = state.config_path.clone();
    let started = config(ORDER);
    let first = Config {
        mode: "dub".into(),
        ..config(&ORDER[..ORDER.len() - 1])
    };
    let second = Config {
        locale: "pt-BR".into(),
        ..config(ORDER)
    };
    assert!(
        futures_util::FutureExt::now_or_never(crate::offer::mode::of(&state)).is_some(),
        "the launch's mode is decided before a save asks for its turn"
    );

    let (held, turn_held) = std::sync::mpsc::channel();
    let (go, going) = std::sync::mpsc::channel::<()>();
    let holder = {
        let (path, first) = (path.clone(), first.clone());
        std::thread::spawn(move || {
            let _turn = super::SAVING
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            held.send(()).expect("held");
            // Until the test says go, or ends.
            if going.recv().is_ok() {
                write_config(&path, &first).expect("first save written");
            }
        })
    };
    turn_held.recv().expect("the turn taken");

    let (app, sent) = (Arc::clone(&state), second.clone());
    let mut waiting = tokio::spawn(async move { put(&app, &sent).await });
    if let Ok(answered) = tokio::time::timeout(HELD_FOR, &mut waiting).await {
        panic!("the second save answered while the first still held the turn: {answered:?}");
    }
    assert_eq!(read_config(&path).expect("read"), started);

    go.send(()).expect("go");
    holder.join().expect("holder");
    let (status, body) = waiting.await.expect("second save");
    assert_eq!(status, StatusCode::CONFLICT, "{body}");
    let envelope: serde_json::Value = serde_json::from_str(&body).expect("json");
    assert_eq!(envelope["kind"], "sources_all_off", "{body}");
    assert_eq!(read_config(&path).expect("read"), first);
}
