//! `POST /api/history/switch-episode`: where "Switch to it now" opens
//! the show picked for a card, from the history.

use super::tests::{body_string, test_app_state};
use super::*;
use axum::body::Body;
use axum::http::Request;
use std::sync::Arc;
use tempfile::TempDir;
use tower::ServiceExt;

const CARD: &str = "hianime:jojos-bizarre-adventure-diamond-is-unbreakable-1388";
const OWN: &str = "hianime:jojos-bizarre-adventure-stardust-crusaders-718";
const OTHER_LISTING: &str = "hianime:jojo-s-bizarre-adventure-part-2-stardust-crusaders-9760";

fn row(ep: &str, id: &str, at: i64, kitsu: Option<&str>) -> crate::history::HistoryEntry {
    crate::history::HistoryEntry {
        ep_no: ep.into(),
        id: id.into(),
        title: id.into(),
        watched_at: Some(at),
        kitsu_id: kitsu.map(str::to_string),
        own_number: true,
    }
}

async fn ask(rows: &[crate::history::HistoryEntry], body: serde_json::Value) -> serde_json::Value {
    let td = TempDir::new().expect("tempdir");
    let state = test_app_state(&td);
    crate::history::write_atomic(&state.history_path, rows).expect("history");
    let response = test_router(Arc::new(state))
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/history/switch-episode")
                .header("content-type", "application/json")
                .body(Body::from(body.to_string()))
                .expect("req"),
        )
        .await
        .expect("oneshot");
    assert_eq!(response.status(), StatusCode::OK);
    serde_json::from_str(&body_string(response).await).expect("json")
}

#[tokio::test]
async fn the_card_corrected_to_a_show_watched_further_opens_where_it_was_left() {
    // The card's line was just named Stardust Crusaders and played
    // last, at episode 2: it is not the pick's own progress.
    let rows = [
        row("2", CARD, 3_000, Some("8063")),
        row("6", OWN, 1_000, Some("8063")),
    ];
    let body =
        serde_json::json!({ "pick": "8063", "card": CARD, "episode": 2, "episode_count": 48 });
    assert_eq!(
        ask(&rows, body).await,
        serde_json::json!({ "episode": 7.0 })
    );
}

#[tokio::test]
async fn the_picks_progress_on_another_listing_counts() {
    let rows = [
        row("2", CARD, 3_000, Some("8063")),
        row("3", OWN, 1_000, Some("8063")),
        row("6", OTHER_LISTING, 2_000, Some("8063")),
    ];
    let body = serde_json::json!({
        "pick": "8063", "card": CARD, "episode": 2, "episode_count": 48, "part_way": [6]
    });
    assert_eq!(
        ask(&rows, body).await,
        serde_json::json!({ "episode": 6.0 })
    );
}

#[tokio::test]
async fn a_pick_behind_or_without_progress_takes_the_cards_episode() {
    let behind = [
        row("2", CARD, 3_000, Some("8063")),
        row("1", OWN, 1_000, Some("8063")),
    ];
    let body = serde_json::json!({ "pick": "8063", "card": CARD, "episode": 2 });
    assert_eq!(
        ask(&behind, body.clone()).await,
        serde_json::json!({ "episode": null })
    );
    let none = [row("2", CARD, 3_000, Some("8063"))];
    assert_eq!(
        ask(&none, body).await,
        serde_json::json!({ "episode": null })
    );
}

#[tokio::test]
async fn a_bare_cards_walked_row_is_the_cards_listing_not_the_picks_progress() {
    // A retired provider's bare card and the walked row with its words
    // are one listing: neither is the pick's own progress.
    let bare = "jojos-bizarre-adventure-diamond-is-unbreakable-77";
    let rows = [
        row(
            "9",
            "hianime:jojos-bizarre-adventure-diamond-is-unbreakable-1388",
            3_000,
            Some("8063"),
        ),
        row("2", bare, 2_000, Some("8063")),
        row("6", OWN, 1_000, Some("8063")),
    ];
    let body =
        serde_json::json!({ "pick": "8063", "card": bare, "episode": 2, "episode_count": 48 });
    assert_eq!(
        ask(&rows, body).await,
        serde_json::json!({ "episode": 7.0 })
    );
}

#[tokio::test]
async fn a_pick_that_is_no_kitsu_id_is_refused() {
    let td = TempDir::new().expect("tempdir");
    let state = test_app_state(&td);
    let response = test_router(Arc::new(state))
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/history/switch-episode")
                .header("content-type", "application/json")
                .body(Body::from(
                    serde_json::json!({ "pick": "not an id", "card": CARD, "episode": 2 })
                        .to_string(),
                ))
                .expect("req"),
        )
        .await
        .expect("oneshot");
    assert!(response.status().is_client_error());
}

/// The switch with the video sources' rollout switch `on` or off: a
/// site stood in for every source asked by number, and the pick's
/// sources keeping its first file as holding episodes 1 and 2 in the
/// sub, as Gintama's is kept.
mod across_joined_files {
    use super::*;
    use crate::sources::by_number::testing::StoodIn;
    use crate::sources::facts::ShowScope;
    use crate::sources::joins::{self, Join};
    use crate::sources::registry::ORDER;
    use crate::sources::Audio;

    const PICK: &str = "8063";

    fn state(on: bool) -> crate::scratch::Scratch<Arc<crate::app::AppState>> {
        let mut providers = crate::provider_set::ProviderSet::for_tests();
        for id in ORDER {
            providers = providers.with_site(*id, Arc::new(StoodIn::default()));
        }
        let state = crate::offer::testing::state_providing(
            crate::offer::testing::NOWHERE,
            crate::offer::mode::decided(on),
            providers,
        );
        for &id in ORDER {
            joins::record(
                &state.cache_pool,
                &ShowScope::new(id, PICK, Audio::Sub),
                Join {
                    first: 1,
                    last: 2,
                    secs: 2_868,
                    split: 1_440,
                },
            );
        }
        state
    }

    async fn ask_in(
        state: &crate::scratch::Scratch<Arc<crate::app::AppState>>,
        rows: &[crate::history::HistoryEntry],
        body: serde_json::Value,
    ) -> serde_json::Value {
        crate::history::write_atomic(&state.history_path, rows).expect("history");
        let response = test_router(Arc::clone(state))
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/history/switch-episode")
                    .header("content-type", "application/json")
                    .body(Body::from(body.to_string()))
                    .expect("req"),
            )
            .await
            .expect("oneshot");
        assert_eq!(response.status(), StatusCode::OK);
        serde_json::from_str(&body_string(response).await).expect("json")
    }

    /// The pick's own row at 2, the card's at 1, where the card plays.
    fn at_two() -> [crate::history::HistoryEntry; 2] {
        [
            row("1", CARD, 3_000, Some(PICK)),
            row("2", OWN, 1_000, Some(PICK)),
        ]
    }

    fn body(extra: serde_json::Value) -> serde_json::Value {
        let mut body = serde_json::json!({
            "pick": PICK, "card": CARD, "episode": 1, "episode_count": 24, "part_way": [2]
        });
        body.as_object_mut()
            .expect("an object")
            .extend(extra.as_object().expect("an object").clone());
        body
    }

    #[tokio::test]
    async fn with_the_switch_on_a_place_inside_a_joined_file_opens_that_file_where_it_begins() {
        let state = state(true);
        assert_eq!(
            ask_in(
                &state,
                &at_two(),
                body(serde_json::json!({ "mode": "sub" }))
            )
            .await,
            serde_json::json!({ "episode": 2.0, "opens": { "episode": 1.0, "at": 1440 }, "holds_to": 2.0 })
        );
        // No audio named reads the sub, as the steps route does.
        assert_eq!(
            ask_in(&state, &at_two(), body(serde_json::json!({}))).await,
            serde_json::json!({ "episode": 2.0, "opens": { "episode": 1.0, "at": 1440 }, "holds_to": 2.0 })
        );
    }

    #[tokio::test]
    async fn with_the_switch_on_the_cards_episode_inside_a_joined_file_opens_that_file() {
        let state = state(true);
        let rows = [row("2", CARD, 3_000, Some(PICK))];
        let body = serde_json::json!({
            "pick": PICK, "card": CARD, "episode": 2, "episode_count": 24, "mode": "sub"
        });
        assert_eq!(
            ask_in(&state, &rows, body).await,
            serde_json::json!({ "episode": null, "opens": { "episode": 1.0, "at": 1440 }, "holds_to": 2.0 })
        );
    }

    #[tokio::test]
    async fn another_audio_or_another_copy_is_answered_as_without_joined_files() {
        let state = state(true);
        for extra in [
            serde_json::json!({ "mode": "dub" }),
            serde_json::json!({ "mode": "sub", "version": "uncensored" }),
        ] {
            assert_eq!(
                ask_in(&state, &at_two(), body(extra.clone())).await,
                serde_json::json!({ "episode": 2.0 }),
                "{extra}"
            );
        }
        // The numbered copy named is the one the files are kept for.
        assert_eq!(
            ask_in(
                &state,
                &at_two(),
                body(serde_json::json!({ "mode": "sub", "version": "standard" }))
            )
            .await,
            serde_json::json!({ "episode": 2.0, "opens": { "episode": 1.0, "at": 1440 }, "holds_to": 2.0 })
        );
    }

    #[tokio::test]
    async fn with_the_switch_off_the_answer_is_the_released_one_whatever_is_kept() {
        // The same history and the same kept files, read by nothing: the
        // answer is the one the released rule gives, field for field.
        let state = state(false);
        let asked = body(serde_json::json!({ "mode": "sub" }));
        let released =
            crate::commands::switch_episode::switch_episode(1.0, Some(2.0), Some(24), &[2.0]);
        assert_eq!(released, Some(2.0));
        assert_eq!(
            ask_in(&state, &at_two(), asked).await,
            serde_json::json!({ "episode": released })
        );
        let rows = [row("2", CARD, 3_000, Some(PICK))];
        let card = serde_json::json!({
            "pick": PICK, "card": CARD, "episode": 2, "episode_count": 24, "mode": "sub"
        });
        assert_eq!(
            ask_in(&state, &rows, card).await,
            serde_json::json!({ "episode": null })
        );
    }

    #[tokio::test]
    async fn a_hole_at_the_next_episode_does_not_move_the_switch() {
        // Finished at 2, and every source notes it has nothing at 3: the
        // switch still opens 3, as Continue names it, and its play says
        // the episode cannot be played rather than open an earlier one.
        let state = state(true);
        for &id in ORDER {
            crate::sources::notes::note_not_there_at(
                &state.cache_pool,
                &ShowScope::new(id, PICK, Audio::Sub),
                "m3",
                3,
                crate::sources::facts::now(),
            );
        }
        let finished = body(serde_json::json!({ "mode": "sub", "part_way": [] }));
        assert_eq!(
            ask_in(&state, &at_two(), finished).await,
            serde_json::json!({ "episode": 3.0 })
        );
    }
}
