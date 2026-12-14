//! Kitsu's word on a listed show, over recorded answers.

use proptest::prelude::*;
use serde_json::json;
use wiremock::matchers::{method, path, query_param};
use wiremock::{Mock, MockServer, ResponseTemplate};

use super::*;

/// Kitsu with entry 7442 mapped to MyAnimeList 14719, whose episodes
/// are `episodes`, each `(number, length)`.
async fn kitsu(episodes: &[(u32, Option<u32>)]) -> MockServer {
    let server = MockServer::start().await;
    let mapped = json!({
        "data": [{ "id": "m1", "type": "mappings",
                   "relationships": { "item": { "data": { "type": "anime", "id": "7442" } } } }],
        "included": [{ "id": "7442", "type": "anime", "attributes": {
            "canonicalTitle": "JoJo's Bizarre Adventure", "titles": {}, "abbreviatedTitles": [],
            "episodeCount": 26, "subtype": "TV" } }],
        "meta": { "count": 1 }
    });
    Mock::given(method("GET"))
        .and(path("/mappings"))
        .and(query_param("filter[externalId]", "14719"))
        .respond_with(ResponseTemplate::new(200).set_body_string(mapped.to_string()))
        .mount(&server)
        .await;
    Mock::given(method("GET"))
        .and(path("/mappings"))
        .and(query_param("filter[externalId]", "2"))
        .respond_with(
            ResponseTemplate::new(200).set_body_string(r#"{"data":[],"meta":{"count":0}}"#),
        )
        .mount(&server)
        .await;
    let rows: Vec<_> = episodes
        .iter()
        .map(|(number, length)| {
            json!({ "id": format!("e{number}"), "type": "episodes", "attributes": {
                "number": number, "length": length, "airdate": "2012-10-06" } })
        })
        .collect();
    Mock::given(method("GET"))
        .and(path("/anime/7442/episodes"))
        .and(query_param("page[limit]", "20"))
        .and(query_param("page[offset]", "0"))
        .respond_with(
            ResponseTemplate::new(200).set_body_string(json!({ "data": rows }).to_string()),
        )
        .mount(&server)
        .await;
    server
}

fn client(server: &MockServer) -> Kitsu {
    Kitsu::new(KitsuClient::with_base(reqwest::Client::new(), server.uri()))
}

#[tokio::test]
async fn a_mapped_show_is_asked_for_as_a_play_asks_with_its_first_episodes_length() {
    let server = kitsu(&[(1, Some(24)), (2, Some(23))]).await;
    let kitsu = client(&server);
    let show = kitsu.show(14_719).await.expect("answers").expect("mapped");
    assert_eq!(show.kitsu_id, "7442");
    assert_eq!(show.title, "JoJo's Bizarre Adventure");
    assert_eq!(show.mal_id, Some(14_719));
    assert_eq!(show.episode_count, Some(26));
    assert_eq!(show.subtype.as_deref(), Some("TV"));
    assert_eq!(show.filing, Filing::Alone);
    assert_eq!(show.length_minutes(1), NonZeroU32::new(24));
    assert_eq!(show.episodes.len(), 1, "episode 1 alone");
    assert_eq!(kitsu.asked(), 2);
}

#[tokio::test]
async fn episode_one_is_found_past_rows_before_it_and_may_have_no_length() {
    let server = kitsu(&[(0, Some(5)), (1, Some(32))]).await;
    let show = client(&server)
        .show(14_719)
        .await
        .expect("answers")
        .expect("mapped");
    assert_eq!(show.length_minutes(1), NonZeroU32::new(32));

    for rows in [&[(1, None)][..], &[(1, Some(0))], &[(2, Some(24))], &[]] {
        let server = kitsu(rows).await;
        let show = client(&server)
            .show(14_719)
            .await
            .expect("answers")
            .expect("mapped");
        assert_eq!(show.length_minutes(1), None, "{rows:?}");
    }
}

#[tokio::test]
async fn a_number_kitsu_maps_nothing_to_is_none_after_one_request() {
    let server = kitsu(&[]).await;
    let kitsu = client(&server);
    assert_eq!(kitsu.show(2).await.expect("answers"), None);
    assert_eq!(kitsu.asked(), 1);
}

#[tokio::test]
async fn kitsus_failure_is_handed_on_and_counted() {
    let server = MockServer::start().await;
    Mock::given(method("GET"))
        .respond_with(ResponseTemplate::new(503))
        .mount(&server)
        .await;
    let kitsu = client(&server);
    assert!(matches!(
        kitsu.show(14_719).await,
        Err(AniError::Upstream { status: 503 })
    ));
    assert_eq!(kitsu.asked(), 1);
}

fn row(number: Option<u32>, length: Option<u32>) -> KitsuEpisode {
    serde_json::from_value(json!({ "id": "e", "number": number, "length": length }))
        .expect("an episode")
}

proptest! {
    /// Episode 1 is the first row numbered 1, its length kept only when
    /// it has one; with no such row, there is none.
    #[test]
    fn episode_one_is_the_first_row_numbered_one(
        rows in proptest::collection::vec(
            (proptest::option::of(0u32..4), proptest::option::of(0u32..200)),
            0..8,
        ),
    ) {
        let episodes: Vec<KitsuEpisode> = rows.iter().map(|(n, l)| row(*n, *l)).collect();
        let expected = rows.iter().find(|(n, _)| *n == Some(1)).map(|(_, length)| EpisodeFacts {
            number: 1,
            length_minutes: length.and_then(NonZeroU32::new),
            aired_on: None,
        });
        prop_assert_eq!(first(&episodes), expected);
    }
}
