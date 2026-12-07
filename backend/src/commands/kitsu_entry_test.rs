//! Kitsu's entry read for a caller that draws no banner
//! ([`kitsu_anime_entry`]), where it meets the show's page.
//!
//! The page fills a cover Kitsu lacks from AniList's banner and keeps
//! the entry with the answer. The entry read asks AniList nothing.
//! These hold the two places the one could spoil the other: a page
//! reading beside it, and a banner that is already at hand.
//!
//! [`kitsu_anime_entry`] is this read with AniList at its real
//! address. The cases make the read it stands for with AniList a
//! stub instead, so that a read which did ask would be counted here
//! and would not leave the machine.

use wiremock::matchers::{method, path, query_param};
use wiremock::{Mock, MockServer, ResponseTemplate};

use super::tests::state_with_kitsu_at;
use super::*;

const DETAIL: &[u8] = include_bytes!("../../../tests/fixtures/kitsu/anime_one_piece_detail.json");

const BANNER: &str = "https://s4.anilist.co/file/anilistcdn/media/anime/banner/21-x.jpg";

/// Kitsu answering `/anime/12` with a detail that has no cover, after
/// `delay`, and its mappings naming MyAnimeList 21: what a banner
/// lookup would take to AniList.
async fn kitsu_without_a_cover(delay: std::time::Duration) -> MockServer {
    let kitsu = MockServer::start().await;
    let mappings = serde_json::json!({
        "data": { "id": "12", "type": "anime", "attributes": { "canonicalTitle": "x" } },
        "included": [{
            "id": "1",
            "type": "mappings",
            "attributes": { "externalSite": "myanimelist/anime", "externalId": "21" },
        }],
    });
    Mock::given(method("GET"))
        .and(path("/anime/12"))
        .and(query_param("include", "mappings"))
        .respond_with(ResponseTemplate::new(200).set_body_json(mappings))
        .with_priority(1)
        .mount(&kitsu)
        .await;
    let mut detail: serde_json::Value = serde_json::from_slice(DETAIL).expect("fixture");
    detail["data"]["attributes"]["coverImage"] = serde_json::Value::Null;
    Mock::given(method("GET"))
        .and(path("/anime/12"))
        .respond_with(
            ResponseTemplate::new(200)
                .insert_header("content-type", "application/vnd.api+json")
                .set_body_json(detail)
                .set_delay(delay),
        )
        .mount(&kitsu)
        .await;
    kitsu
}

/// An AniList that expects to be asked nothing.
async fn anilist_unasked() -> MockServer {
    let anilist = MockServer::start().await;
    Mock::given(method("POST"))
        .respond_with(ResponseTemplate::new(500))
        .expect(0)
        .mount(&anilist)
        .await;
    anilist
}

/// The entry read of anime 12, as [`kitsu_anime_entry`] makes it,
/// with AniList at `anilist`.
async fn entry(state: &AppState, anilist: &MockServer) -> KitsuAnimeRef {
    anime_detail_read(state, "12", Some(&anilist.uri()), |_| {}, Banner::AtHand)
        .await
        .expect("the entry")
}

/// The kept detail row for anime 12, if there is one.
fn kept_row(state: &AppState) -> Option<String> {
    meta_cache_get(&state.cache_pool, &anime_detail_key("12")).expect("the cache")
}

#[tokio::test]
async fn a_page_reading_beside_the_entry_read_asks_for_its_banner_itself() {
    // The entry read is under way, Kitsu slow to answer it, when the
    // show's page reads the same detail. Two reads of one detail
    // share a request while it is in flight. These two must not: the
    // entry read's answer has no banner and is not kept, and a page
    // handed it would show no banner and queue no retry.
    let kitsu = kitsu_without_a_cover(std::time::Duration::from_millis(200)).await;
    let anilist = MockServer::start().await;
    Mock::given(method("POST"))
        .respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!({
            "data": { "Media": { "bannerImage": BANNER } }
        })))
        .expect(1)
        .mount(&anilist)
        .await;
    let state = state_with_kitsu_at(&kitsu.uri());
    let stub = anilist.uri();
    let (entry, page) = tokio::join!(
        // Aimed at the same AniList as the page's, so that only what
        // each does about a banner tells them apart in flight.
        anime_detail_read(&state, "12", Some(&stub), |_| {}, Banner::AtHand),
        kitsu_anime_detail_with_anilist_base(&state, "12", Some(&stub))
    );
    let (entry, page) = (
        entry.expect("the entry read"),
        page.expect("the page's read"),
    );
    assert_eq!(
        entry.cover_image, None,
        "the entry read asked for no banner"
    );
    assert_eq!(page.anilist_banner.as_deref(), Some(BANNER));
    assert_eq!(
        page.cover_image.and_then(|c| c.large).as_deref(),
        Some(BANNER)
    );
    // One request to AniList, the page's, and the row kept is the
    // page's, banner and all.
    anilist.verify().await;
    let row = kept_row(&state).expect("the page keeps its row");
    assert!(row.contains(BANNER), "{row}");
}

#[tokio::test]
async fn a_banner_the_continue_row_asked_for_is_taken_and_the_entry_kept() {
    // A Continue strip's warm asked AniList for this show's banner
    // and kept the answer. Nothing is left to ask, so the entry read
    // takes it and keeps the row, as the page would have.
    let kitsu = kitsu_without_a_cover(std::time::Duration::ZERO).await;
    let anilist = anilist_unasked().await;
    let state = state_with_kitsu_at(&kitsu.uri());
    super::super::anilist_banner_memo::remember_warmed(&state.cache_pool, "12", Some(BANNER));
    let entry = entry(&state, &anilist).await;
    assert_eq!(entry.anilist_banner.as_deref(), Some(BANNER));
    let row = kept_row(&state).expect("the row is kept");
    assert!(row.contains(BANNER), "{row}");
    // Taken once: the row carries it from here.
    assert_eq!(
        super::super::anilist_banner_memo::take_warmed(&state.cache_pool, "12"),
        None
    );
    anilist.verify().await;
}

#[tokio::test]
async fn a_banner_the_trending_row_brought_is_taken_and_the_entry_kept() {
    // The home page's trending request brought this show's banner
    // and it is remembered for the show.
    let kitsu = kitsu_without_a_cover(std::time::Duration::ZERO).await;
    let anilist = anilist_unasked().await;
    let state = state_with_kitsu_at(&kitsu.uri());
    let mut listed = entry(&state, &anilist).await;
    assert_eq!(kept_row(&state), None, "nothing is at hand yet");
    listed.anilist_banner = Some(BANNER.to_owned());
    super::super::anilist_banner_memo::remember(&state.cache_pool, &[listed]);
    let entry = entry(&state, &anilist).await;
    assert_eq!(entry.anilist_banner.as_deref(), Some(BANNER));
    assert_eq!(
        entry.cover_image.and_then(|c| c.large).as_deref(),
        Some(BANNER)
    );
    let row = kept_row(&state).expect("the row is kept");
    assert!(row.contains(BANNER), "{row}");
    anilist.verify().await;
}

#[tokio::test]
async fn an_answer_at_hand_that_anilist_has_no_banner_keeps_the_entry_too() {
    // "AniList has none" is an answer as well. The entry has no cover
    // and nothing is left to ask, so the row is kept without one.
    let kitsu = kitsu_without_a_cover(std::time::Duration::ZERO).await;
    let anilist = anilist_unasked().await;
    let state = state_with_kitsu_at(&kitsu.uri());
    super::super::anilist_banner_memo::remember_warmed(&state.cache_pool, "12", None);
    let entry = entry(&state, &anilist).await;
    assert_eq!(entry.cover_image, None);
    assert!(
        kept_row(&state).is_some(),
        "an answered banner keeps the row"
    );
    anilist.verify().await;
}

#[tokio::test]
async fn with_nothing_at_hand_the_entry_is_served_and_not_kept() {
    let kitsu = kitsu_without_a_cover(std::time::Duration::ZERO).await;
    let anilist = anilist_unasked().await;
    let state = state_with_kitsu_at(&kitsu.uri());
    let entry = entry(&state, &anilist).await;
    assert_eq!(entry.id, "12");
    assert_eq!(entry.cover_image, None);
    assert_eq!(kept_row(&state), None);
    // Only the detail was asked of Kitsu: not the mappings a banner
    // lookup starts from.
    let asked = kitsu.received_requests().await.expect("requests");
    assert_eq!(asked.len(), 1, "{asked:?}");
    anilist.verify().await;
}
