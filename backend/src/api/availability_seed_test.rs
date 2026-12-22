//! `POST /api/availability/seed`: the search page, with the video
//! sources on, checks the cards whose verdict nothing kept one at a
//! time, and each check reads which AniList media record its show's
//! MyAnimeList id. The page hands the route those cards' shows first,
//! and the route asks that for all of them together
//! (`commands::anilist_ids::keep_checks_recordings`), answering once it
//! is kept. With the switch off nothing reads it, and the route asks
//! nothing.

use super::*;

/// The seed for show 1 and a value that is no Kitsu id.
const SEED: &str = r#"{"kitsu_ids":["1","not an id"]}"#;

#[tokio::test]
async fn with_the_switch_on_the_seed_reads_its_shows_mappings_and_answers_once_kept() {
    let kitsu = kitsu().await;
    let (state, _) = state(&kitsu, true);
    let router = test_router(Arc::clone(&state));
    let told = told(send(&router, "/api/availability/seed", SEED).await).await;
    assert_eq!(told.status, StatusCode::NO_CONTENT);
    // Show 1's mappings read, for its MyAnimeList id, whose recording
    // media are kept already: nothing asked of AniList.
    assert!(
        asked_of(&kitsu).await.iter().any(|p| p == "/anime/1"),
        "{:?}",
        asked_of(&kitsu).await
    );
}

#[tokio::test]
async fn with_the_switch_off_the_seed_asks_nothing() {
    let kitsu = kitsu().await;
    let (state, _) = state(&kitsu, false);
    let router = test_router(Arc::clone(&state));
    let told = told(send(&router, "/api/availability/seed", SEED).await).await;
    assert_eq!(told.status, StatusCode::NO_CONTENT);
    assert_eq!(asked_of(&kitsu).await, Vec::<String>::new());
}

/// The Kitsu entries the seed asked for, by path, each as often as it
/// was asked.
async fn entries_asked(kitsu: &MockServer) -> Vec<String> {
    asked_of(kitsu)
        .await
        .into_iter()
        .filter(|p| p.starts_with("/anime/"))
        .collect()
}

#[tokio::test]
async fn the_seed_reads_each_show_once_and_nothing_for_a_value_that_is_no_id() {
    let kitsu = kitsu().await;
    let (state, _) = state(&kitsu, true);
    let router = test_router(Arc::clone(&state));
    let body = r#"{"kitsu_ids":["1","1","not an id","1","../anime/2"]}"#;
    let told = told(send(&router, "/api/availability/seed", body).await).await;
    assert_eq!(told.status, StatusCode::NO_CONTENT);
    assert_eq!(entries_asked(&kitsu).await, vec!["/anime/1".to_string()]);
}

#[tokio::test]
async fn the_seed_reads_no_more_than_its_first_fifty_values() {
    let kitsu = kitsu().await;
    let (state, _) = state(&kitsu, true);
    let router = test_router(Arc::clone(&state));
    let ids: Vec<String> = (1..=60).map(|n| n.to_string()).collect();
    let body = serde_json::json!({ "kitsu_ids": ids }).to_string();
    let told = told(send(&router, "/api/availability/seed", &body).await).await;
    assert_eq!(told.status, StatusCode::NO_CONTENT);
    let mut asked = entries_asked(&kitsu).await;
    asked.sort();
    asked.dedup();
    let mut first_fifty: Vec<String> = (1..=50).map(|n| format!("/anime/{n}")).collect();
    first_fifty.sort();
    assert_eq!(asked, first_fifty);
}
