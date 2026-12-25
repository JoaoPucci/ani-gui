//! The two reads a page makes beside the check: where its viewer goes
//! from where they stand, and what is known of the other audio. Both
//! answer the same way whichever way the app finds video: the first
//! reads only what the page sends, the second what the batch read of
//! the other audio answers in the launch's mode.

use std::sync::Arc;

use axum::http::StatusCode;
use serde_json::{json, Value};

use super::tests::{answered, kitsu, send, told};
use crate::api::test_router;
use crate::commands::availability::{write_cache_full, AvailabilityResponse};
use crate::offer::mode::decided;
use crate::offer::testing::state_providing;
use crate::provider_set::ProviderSet;
use crate::sources::registry;

const STEPS: &str = "/api/availability/steps";
const OTHER_AUDIO: &str = "/api/availability/other-audio";
const BATCH: &str = "/api/availability/batch";

/// A state walking the released provider, which has answered this
/// launch: its negative rows stand ([`crate::commands::availability`]'s
/// batch serves one only from a provider that has).
fn state(kitsu: &str, on: bool) -> crate::scratch::Scratch<Arc<crate::app::AppState>> {
    let walk = registry::legacy_walk();
    let state = state_providing(kitsu, decided(on), ProviderSet::listing(walk.clone()));
    state.providers.gate(walk[0]).record(
        crate::scraper::gate::ScrapeOutcome::Success,
        tokio::time::Instant::now(),
    );
    state
}

/// A row for show `id` in `mode`, as the check keeps one, from the
/// provider the launch walks.
fn kept(state: &crate::app::AppState, id: &str, mode: &str, available: bool, count: Option<u32>) {
    write_cache_full(
        state,
        id,
        mode,
        Some("finished"),
        &AvailabilityResponse {
            available,
            episode_count: count,
            extra_episodes: Vec::new(),
            episode_count_approximate: false,
            gate_refused: false,
            provider: Some(registry::legacy_walk()[0]),
            unsettled: None,
            versions: Vec::new(),
        },
    );
}

#[tokio::test]
async fn where_a_viewer_goes_is_answered_ask_by_ask_and_alike_in_both_ways() {
    let kitsu = kitsu().await;
    let body = json!({ "asks": [
        { "cap": 12, "last_watched": 5, "left_part_way": false },
        { "cap": 12, "extras": ["12.1", "12.2"], "playing": 12.1 },
        { "download_max": 13 },
        {}
    ]})
    .to_string();
    let mut answers = Vec::new();
    for on in [false, true] {
        let state = state(&kitsu.uri(), on);
        answers.push(answered(&test_router(Arc::clone(&state)), STEPS, &body).await);
    }
    assert_eq!(answers[0], answers[1], "one answer in both ways");
    let steps = answers[0]["steps"].as_array().expect("a list of answers");
    assert_eq!(steps.len(), 4, "one answer per ask, in order");
    assert_eq!(steps[0]["resume"]["episode"].as_f64(), Some(6.0));
    assert!(steps[0].get("around").is_none(), "no episode plays");
    assert_eq!(steps[1]["around"]["next"]["episode"].as_f64(), Some(12.2));
    assert_eq!(steps[1]["around"]["next"]["open"], json!(true));
    assert_eq!(
        steps[1]["around"]["previous"]["episode"].as_f64(),
        Some(12.0)
    );
    assert_eq!(steps[2]["download"], json!({ "from": 1, "to": 13 }));
    assert_eq!(steps[3]["resume"]["episode"].as_f64(), Some(1.0));
    assert_eq!(steps[3]["download"], json!({ "from": 1, "to": 10 }));
}

#[tokio::test]
async fn an_ask_the_route_cannot_read_is_refused() {
    let kitsu = kitsu().await;
    let state = state(&kitsu.uri(), false);
    let router = test_router(Arc::clone(&state));
    for body in [r#"{"asks":[{"cap":-1}]}"#, r#"{"asks":{}}"#, "{}"] {
        let status = told(send(&router, STEPS, body).await).await.status;
        assert!(status.is_client_error(), "{body}: {status}");
    }
}

/// What the other-audio route answers for show `id` asked in `mode`
/// about `episode`, on `router`.
async fn other_audio(router: &axum::Router, id: &str, mode: &str, episode: Value) -> Value {
    let body = json!({ "kitsu_id": id, "mode": mode, "episode": episode }).to_string();
    answered(router, OTHER_AUDIO, &body).await
}

#[tokio::test]
async fn the_other_audio_is_what_its_kept_row_says_of_the_show_and_the_episode() {
    let kitsu = kitsu().await;
    let state = state(&kitsu.uri(), false);
    // Show 7: dubbed to episode 12. Show 8: no dub. Show 9: dubbed,
    // with no count kept. Show 10: never asked about.
    kept(&state, "7", "dub", true, Some(12));
    kept(&state, "8", "dub", false, None);
    kept(&state, "9", "dub", true, None);
    // Show 11: subbed to episode 4, asked about from the dub.
    kept(&state, "11", "sub", true, Some(4));
    let router = test_router(Arc::clone(&state));
    let cases = [
        (
            "7",
            "sub",
            json!(12),
            json!({ "show": true, "episode": true }),
        ),
        (
            "7",
            "sub",
            json!(13),
            json!({ "show": true, "episode": false }),
        ),
        (
            "7",
            "sub",
            json!(7.5),
            json!({ "show": true, "episode": null }),
        ),
        (
            "7",
            "sub",
            Value::Null,
            json!({ "show": true, "episode": null }),
        ),
        (
            "8",
            "sub",
            json!(1),
            json!({ "show": false, "episode": false }),
        ),
        (
            "8",
            "sub",
            Value::Null,
            json!({ "show": false, "episode": false }),
        ),
        (
            "9",
            "sub",
            json!(30),
            json!({ "show": true, "episode": null }),
        ),
        (
            "10",
            "sub",
            json!(1),
            json!({ "show": null, "episode": null }),
        ),
        (
            "11",
            "dub",
            json!(5),
            json!({ "show": true, "episode": false }),
        ),
        // Anything but a dub plays as the sub, whose other is the dub.
        ("7", "", json!(12), json!({ "show": true, "episode": true })),
    ];
    for (id, mode, episode, want) in cases {
        let got = other_audio(&router, id, mode, episode.clone()).await;
        assert_eq!(got, want, "show {id} in {mode:?} at {episode}");
    }
}

#[tokio::test]
async fn the_other_audio_is_read_as_the_batch_reads_it_in_either_way() {
    let kitsu = kitsu().await;
    for on in [false, true] {
        let state = state(&kitsu.uri(), on);
        kept(&state, "7", "dub", true, Some(12));
        kept(&state, "8", "dub", false, None);
        let router = test_router(Arc::clone(&state));
        let batch = answered(
            &router,
            BATCH,
            r#"{"kitsu_ids":["7","8","10"],"mode":"dub"}"#,
        )
        .await;
        for id in ["7", "8", "10"] {
            let got = other_audio(&router, id, "sub", Value::Null).await;
            let show = match (&batch["cached"][id], &batch["playable_episode_counts"][id]) {
                (Value::Bool(false), _) => json!(false),
                (Value::Bool(true), count) if count == &json!(0) => Value::Null,
                (Value::Bool(true), _) => json!(true),
                _ => Value::Null,
            };
            assert_eq!(got["show"], show, "show {id}, switch on: {on}");
        }
    }
}

#[tokio::test]
async fn an_other_audio_ask_naming_no_show_claims_nothing() {
    let kitsu = kitsu().await;
    let state = state(&kitsu.uri(), false);
    let router = test_router(Arc::clone(&state));
    let got = other_audio(&router, "", "sub", json!(1)).await;
    assert_eq!(got, json!({ "show": null, "episode": null }));
    assert_eq!(
        told(send(&router, OTHER_AUDIO, r#"{"mode":"sub"}"#).await)
            .await
            .status,
        StatusCode::UNPROCESSABLE_ENTITY,
        "a question with no show is not a question"
    );
}
