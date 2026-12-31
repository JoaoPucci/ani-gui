//! What Home's cards are told across one step after another, inside
//! the backend: a warm handed in by the route and drained, what a
//! profile kept before the sources existed, a viewer's ask to check
//! again, a source switched off and on, and a card's check the site
//! refuses before a viewer's.

use std::sync::Arc;

use serde_json::json;

use super::*;

/// The settings with `off` switched off.
fn switched_off(state: &AppState, off: &[SourceId]) {
    let config = crate::config::Config {
        sources_off: off.iter().map(|id| id.label().to_string()).collect(),
        ..crate::config::Config::default()
    };
    crate::config::write_config(&state.config_path, &config).expect("settings written");
}

/// The rows the sources keep as their own facts.
fn sources_rows(state: &AppState) -> Vec<String> {
    rows(state)
        .into_iter()
        .filter(|key| key.starts_with("source-carried:") || key.starts_with("source-reach:"))
        .collect()
}

#[tokio::test]
async fn a_warm_the_route_hands_in_of_a_show_no_source_has_lists_it_as_not_playable() {
    let kitsu = kitsu().await;
    let (state, [first, second], table) =
        seated_with(&kitsu, true, &[], &[], TableProvider::new().no_hits());
    let app = test_router(Arc::clone(&state));
    let items = json!({ "items": [serde_json::from_str::<Value>(ASKED).expect("the question")] });
    let handed = send(&app, "/api/availability/warm", &items.to_string()).await;
    assert_eq!(handed.status(), axum::http::StatusCode::ACCEPTED);
    state.availability_refreshes.warm_queue.drained().await;
    assert!(!first.asked().is_empty() && !second.asked().is_empty());
    assert!(
        !table.asked().is_empty(),
        "the listing's site was never asked"
    );
    let batch = answered(&app, "/api/availability/batch", BATCH).await;
    assert_eq!(batch["cached"], json!({ "1": false }));
}

#[tokio::test]
async fn a_released_no_is_not_known_until_its_site_has_answered_this_launch_then_no() {
    let kitsu = kitsu().await;
    let (state, _, table) = seated_holding(&kitsu, true, &[listing()], &[]);
    let app = test_router(Arc::clone(&state));
    // The sources asked by number keep a no of their own.
    answered(&app, "/api/availability", &card()).await;
    switched_off(&state, &[]);
    // The row the released check kept of the show: not found, by the
    // site the listing source reads.
    let released_no = json!({
        "available": false,
        "episode_count": null,
        "extra_episodes": [],
        "episode_count_approximate": false,
        "provider": registry::legacy_walk()[0],
    });
    crate::cache::meta_cache_put(
        &state.cache_pool,
        &crate::commands::availability::cache_key("1", "sub"),
        &released_no.to_string(),
        3600,
    )
    .expect("kept");
    // Its site not seen answering this launch, the released no is not an
    // answer: one source settles nothing, and the card is told nothing.
    let batch = answered(&app, "/api/availability/batch", BATCH).await;
    assert_eq!(batch["cached"], json!({}));
    // Once the site has been seen answering, the kept no stands, and
    // every source says no, with nobody asked.
    state.providers.gate(registry::legacy_walk()[0]).record(
        crate::scraper::gate::ScrapeOutcome::Success,
        tokio::time::Instant::now(),
    );
    let batch = answered(&app, "/api/availability/batch", BATCH).await;
    assert_eq!(batch["cached"], json!({ "1": false }));
    assert!(table.asked().is_empty());
}

#[tokio::test]
async fn a_viewers_check_again_that_finds_the_show_lists_a_card_kept_as_not_carried_as_playable() {
    let kitsu = kitsu().await;
    let (state, [first, _], _) = seated_holding(&kitsu, true, &[listing()], &[]);
    let app = test_router(Arc::clone(&state));
    answered(&app, "/api/availability", &card()).await;
    let batch = answered(&app, "/api/availability/batch", BATCH).await;
    assert_eq!(batch["cached"], json!({ "1": false }));
    // The site has added the show since.
    first.now_holding(1, [1, 2]);
    let again = answered(
        &app,
        "/api/availability",
        &with(&json!({ "bypass_cache": true })),
    )
    .await;
    assert_eq!(again["available"], true);
    assert_eq!(again["episode_count"], 2);
    let batch = answered(&app, "/api/availability/batch", BATCH).await;
    assert_eq!(batch["cached"], json!({ "1": true }));
}

#[tokio::test]
async fn a_source_switched_off_and_on_again_keeps_its_facts_and_the_cards_verdict() {
    let kitsu = kitsu().await;
    let [first_id, _] = by_number();
    let (state, [first, second], _) = seated(&kitsu, true, &[listing()]);
    let app = test_router(Arc::clone(&state));
    answered(&app, "/api/availability", &card()).await;
    assert_eq!(first.asked(), vec![(1, 1)]);
    assert!(second.asked().is_empty());
    let kept = sources_rows(&state);
    assert!(!kept.is_empty());
    let batch = answered(&app, "/api/availability/batch", BATCH).await;
    assert_eq!(batch["cached"], json!({ "1": true }));
    // Off: what it kept cannot be played now, and nobody else has said
    // anything.
    switched_off(&state, &[listing(), first_id]);
    let batch = answered(&app, "/api/availability/batch", BATCH).await;
    assert_eq!(batch["cached"], json!({}));
    assert_eq!(sources_rows(&state), kept);
    // On again: the same verdict, from the same rows, asking nobody.
    switched_off(&state, &[listing()]);
    let batch = answered(&app, "/api/availability/batch", BATCH).await;
    assert_eq!(batch["cached"], json!({ "1": true }));
    assert_eq!(sources_rows(&state), kept);
    assert_eq!(first.asked(), vec![(1, 1)]);
    assert!(second.asked().is_empty());
}

#[tokio::test]
async fn a_cards_check_the_site_refuses_leaves_it_to_be_asked_for_a_viewer() {
    let kitsu = kitsu().await;
    let [first_id, _] = by_number();
    let (state, [first, second], _) = seated(&kitsu, true, &[listing()]);
    // Too many requests, for the episode a card's check asks.
    first.refusing_at(1, 429);
    let app = test_router(Arc::clone(&state));
    let card_told = answered(&app, "/api/availability", &card()).await;
    // It refused, so the card went on to the next source, which has the
    // show.
    assert_eq!(first.refused(), vec![1]);
    assert!(first.asked().is_empty());
    assert_eq!(second.asked(), vec![(1, 1)]);
    assert_eq!(card_told["available"], true);
    // A card's check rests nothing.
    assert_eq!(health::kept(&state.cache_pool, first_id), Health::default());
    // A viewer's ask goes to it still.
    let answer = answered(&app, "/api/availability", ASKED).await;
    assert_eq!(answer["episode_count"], 2);
    assert_eq!(first.asked(), vec![(1, 2)]);
}
