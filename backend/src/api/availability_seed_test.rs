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
