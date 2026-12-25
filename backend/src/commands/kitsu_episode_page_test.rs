//! The page read that says how many rows Kitsu served
//! ([`kitsu_episode_page_served`]).
//!
//! A kept page holds the rows the parser kept and nothing of how many
//! Kitsu served. Only the read that asks Kitsu knows that, so it is
//! the one that says it.

use wiremock::matchers::{method, path, query_param};
use wiremock::{Mock, MockServer, ResponseTemplate};

use super::tests::state_with_kitsu_at;
use super::*;

/// Kitsu's first page for anime 12: three rows, the second with
/// neither a title nor an air date.
async fn kitsu_with_a_bare_row() -> MockServer {
    let kitsu = MockServer::start().await;
    let row = |n: u32, title: Option<&str>, airdate: Option<&str>| {
        serde_json::json!({ "id": format!("e{n}"), "type": "episodes", "attributes": {
            "canonicalTitle": title, "number": n, "length": 24, "airdate": airdate } })
    };
    let body = serde_json::json!({ "data": [
        row(1, Some("One"), Some("2026-11-23")),
        row(2, None, None),
        row(3, None, Some("2026-12-07")),
    ] });
    Mock::given(method("GET"))
        .and(path("/anime/12/episodes"))
        .and(query_param("page[offset]", "0"))
        .respond_with(ResponseTemplate::new(200).set_body_json(body))
        .expect(1)
        .mount(&kitsu)
        .await;
    kitsu
}

fn kept_page(state: &AppState) -> Option<String> {
    let key = format!("{}12:p1", crate::cache::families::KITSU_EPISODES);
    meta_cache_get(&state.cache_pool, &key).expect("the cache")
}

#[tokio::test]
async fn the_read_that_asks_kitsu_says_how_many_rows_it_served() {
    let kitsu = kitsu_with_a_bare_row().await;
    let state = state_with_kitsu_at(&kitsu.uri());
    let (episodes, served) = kitsu_episode_page_served(&state, "12", 1)
        .await
        .expect("the page");
    let numbers: Vec<_> = episodes.iter().filter_map(|e| e.number).collect();
    assert_eq!(numbers, [1, 3]);
    assert_eq!(served, Some(3));
    // The page is kept as the show's own page keeps it: the rows the
    // parser kept, and nothing else.
    let kept = kept_page(&state).expect("the page is kept");
    assert_eq!(kept, serde_json::to_string(&episodes).expect("page"));
}

#[tokio::test]
async fn a_kept_page_answers_without_kitsu_and_says_nothing_of_what_was_served() {
    let kitsu = kitsu_with_a_bare_row().await;
    let state = state_with_kitsu_at(&kitsu.uri());
    let first = kitsu_episode_page(&state, "12", 1).await.expect("the page");
    let (again, served) = kitsu_episode_page_served(&state, "12", 1)
        .await
        .expect("the page");
    assert_eq!(again, first);
    assert_eq!(served, None);
    // One request in all: the mock expects no second.
    kitsu.verify().await;
}
