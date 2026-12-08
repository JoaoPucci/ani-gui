//! The check with the sources asked by number seated: a site stood in
//! for each, and what the settings and a source's health let the
//! offer ask of them.

use std::sync::Arc;

use serde_json::{json, Value};
use wiremock::matchers::{method, path};
use wiremock::{Mock, MockServer, ResponseTemplate};

use super::tests::{answered, kitsu, released, rows, send, told, with, ASKED};
use crate::api::test_router;
use crate::app::AppState;
use crate::offer::mode::decided;
use crate::offer::testing::state_providing;
use crate::provider_set::ProviderSet;
use crate::scraper::table_provider::TableProvider;
use crate::scratch::Scratch;
use crate::sources::by_number::testing::StoodIn;
use crate::sources::health::{self, Failure, Health, Outcome};
use crate::sources::registry::{self, SourceId, ORDER};

/// The two sources asked by number, in their order.
fn by_number() -> [SourceId; 2] {
    let ids: Vec<SourceId> = ORDER
        .iter()
        .copied()
        .filter(|id| id.descriptor().addressing == crate::sources::Addressing::ByTrackerNumber)
        .collect();
    [ids[0], ids[1]]
}

/// A seated state: Kitsu at `kitsu`, the switch `on` or off, `off`
/// switched off in the settings, a site stood in for each source
/// asked by number holding show 1's two episodes on MyAnimeList's
/// entry 1, and the listing source a table holding them too.
fn seated(
    kitsu: &MockServer,
    on: bool,
    off: &[SourceId],
) -> (
    Scratch<Arc<AppState>>,
    [Arc<StoodIn>; 2],
    Arc<TableProvider>,
) {
    let walk = registry::legacy_walk();
    let table = Arc::new(
        TableProvider::one_show(
            "Show 1",
            ("show-1-7", "Show 1"),
            &[(7001, 1), (7002, 2)],
            &[7001, 7002],
            "https://cdn.invalid/show-1/master.m3u8",
        )
        .answering_as(walk[0]),
    );
    let sites = [
        Arc::new(StoodIn::holding(1, [1, 2])),
        Arc::new(StoodIn::holding(1, [1, 2])),
    ];
    let mut providers = ProviderSet::listing(walk).with_stub(Arc::clone(&table));
    for (id, site) in by_number().into_iter().zip(&sites) {
        providers = providers.with_site(id, site.clone());
    }
    let state = state_providing(&kitsu.uri(), decided(on), providers);
    crate::cache::meta_cache_put(
        &state.cache_pool,
        &format!("{}1", crate::cache::families::ANILIST_MEDIA_RECORDING_MAL),
        "",
        3600,
    )
    .expect("seed AniList's media for the entry");
    let config = crate::config::Config {
        sources_off: off.iter().map(|id| id.label().to_string()).collect(),
        ..crate::config::Config::default()
    };
    crate::config::write_config(&state.config_path, &config).expect("settings written");
    (state, sites, table)
}

fn down(state: &AppState, id: SourceId, at: u64) {
    health::record(&state.cache_pool, id, Outcome::Failed(Failure::AtOnce), at);
}

/// The answer, without the change signal, which names the reading
/// and not what it said.
fn said(mut answer: Value) -> Value {
    answer
        .as_object_mut()
        .expect("an object")
        .remove("revision");
    answer
}

#[tokio::test]
async fn the_first_source_asked_by_number_answers_a_show_it_carries_to_its_count() {
    let kitsu = kitsu().await;
    let (state, [first, second], table) = seated(&kitsu, true, &[]);
    let app = test_router(Arc::clone(&state));
    let answer = answered(&app, "/api/availability", ASKED).await;
    assert_eq!(answer["available"], true);
    assert_eq!(answer["episode_count"], 2);
    assert_eq!(first.asked(), vec![(1, 2)]);
    // It reached the count: nobody after it was asked.
    assert!(second.asked().is_empty());
    assert_eq!(table.asked(), []);
}

#[tokio::test]
async fn a_source_switched_off_is_never_asked() {
    let kitsu = kitsu().await;
    let [first_id, _] = by_number();
    let (state, [first, second], _) = seated(&kitsu, true, &[first_id]);
    let app = test_router(Arc::clone(&state));
    let answer = answered(&app, "/api/availability", ASKED).await;
    assert_eq!(answer["episode_count"], 2);
    let rechecked = with(&json!({ "bypass_cache": true }));
    answered(&app, "/api/availability", &rechecked).await;
    assert!(first.asked().is_empty(), "{:?}", first.asked());
    assert!(!second.asked().is_empty());
}

#[tokio::test]
async fn a_source_down_with_no_trial_due_is_asked_nothing() {
    let kitsu = kitsu().await;
    let [first_id, _] = by_number();
    let (state, [first, second], _) = seated(&kitsu, true, &[]);
    down(&state, first_id, crate::sources::facts::now());
    let app = test_router(Arc::clone(&state));
    let answer = answered(&app, "/api/availability", ASKED).await;
    assert_eq!(answer["episode_count"], 2);
    let rechecked = with(&json!({ "bypass_cache": true }));
    answered(&app, "/api/availability", &rechecked).await;
    assert!(first.asked().is_empty(), "{:?}", first.asked());
    assert!(!second.asked().is_empty());
}

#[tokio::test]
async fn a_source_due_a_trial_is_asked_by_a_viewer_and_comes_up_when_it_answers() {
    let kitsu = kitsu().await;
    let [first_id, _] = by_number();
    let (state, [first, _], _) = seated(&kitsu, true, &[]);
    down(
        &state,
        first_id,
        crate::sources::facts::now() - health::backoff(1),
    );
    let app = test_router(Arc::clone(&state));
    // A card's check runs no trial.
    answered(
        &app,
        "/api/availability",
        &with(&json!({ "background": true })),
    )
    .await;
    assert!(first.asked().is_empty());
    answered(&app, "/api/availability", ASKED).await;
    assert_eq!(first.asked(), vec![(1, 2)]);
    assert!(matches!(
        health::kept(&state.cache_pool, first_id),
        Health::Up { .. }
    ));
}

#[tokio::test]
async fn with_nothing_kept_a_viewer_is_told_the_same_of_a_source_switched_off_and_one_down() {
    let kitsu = kitsu().await;
    let [first_id, _] = by_number();
    let (off, [off_first, _], _) = seated(&kitsu, true, &[first_id]);
    let (is_down, [down_first, _], _) = seated(&kitsu, true, &[]);
    down(&is_down, first_id, crate::sources::facts::now());
    for asked in [ASKED.to_string(), with(&json!({ "bypass_cache": true }))] {
        let from_off = answered(&test_router(Arc::clone(&off)), "/api/availability", &asked).await;
        let from_down = answered(
            &test_router(Arc::clone(&is_down)),
            "/api/availability",
            &asked,
        )
        .await;
        assert_eq!(said(from_off), said(from_down), "{asked}");
    }
    assert!(off_first.asked().is_empty() && down_first.asked().is_empty());
}

#[tokio::test]
async fn with_the_switch_off_no_source_asked_by_number_is_asked_kept_or_recorded() {
    let kitsu = kitsu().await;
    let (state, [first, second], table) = seated(&kitsu, false, &[]);
    let app = test_router(Arc::clone(&state));
    for asked in [ASKED.to_string(), with(&json!({ "bypass_cache": true }))] {
        let routed = told(send(&app, "/api/availability", &asked).await).await;
        let alone =
            told(send(&released(Arc::clone(&state)), "/api/availability", &asked).await).await;
        assert_eq!(routed.status, alone.status, "{asked}");
    }
    assert!(first.asked().is_empty() && second.asked().is_empty());
    assert!(
        !table.asked().is_empty(),
        "the released check asked its site"
    );
    let kept = rows(&state);
    assert!(
        !kept.iter().any(|key| key.starts_with("source-")),
        "{kept:?}"
    );
}

/// Kitsu answering for show 1 as `kitsu` does, rated for adults.
async fn kitsu_rated_for_adults() -> MockServer {
    let server = MockServer::start().await;
    let entry = json!({
        "data": { "id": "1", "type": "anime", "attributes": {
            "canonicalTitle": "Show 1", "titles": { "en_jp": "Show 1" }, "abbreviatedTitles": [],
            "slug": "show-1", "synopsis": "", "startDate": "1998-04-03", "endDate": "1998-04-10",
            "episodeCount": 2, "subtype": "TV", "status": "finished",
            "ageRating": "R18", "ageRatingGuide": "Explicit", "nsfw": true,
            "posterImage": { "large": "https://media.kitsu.app/p.jpg" },
            "coverImage": { "large": "https://media.kitsu.app/c.jpg" } }},
        "included": [{ "id": "m1", "type": "mappings",
            "attributes": { "externalSite": "myanimelist/anime", "externalId": "1" } }]
    });
    let mapped = json!({
        "data": [{ "id": "m1", "type": "mappings",
                   "relationships": { "item": { "data": { "type": "anime", "id": "1" } } } }],
        "included": [{ "id": "1", "type": "anime", "attributes": {
            "canonicalTitle": "Show 1", "titles": {}, "abbreviatedTitles": [],
            "episodeCount": 2, "startDate": "1998-04-03", "endDate": "1998-04-10",
            "subtype": "TV", "ageRating": "R18", "nsfw": true } }],
        "meta": { "count": 1 }
    });
    for (at, body) in [("/anime/1", entry), ("/mappings", mapped)] {
        Mock::given(method("GET"))
            .and(path(at))
            .respond_with(ResponseTemplate::new(200).set_body_string(body.to_string()))
            .mount(&server)
            .await;
    }
    server
}

#[tokio::test]
async fn a_show_rated_for_adults_is_asked_by_number_as_any_other() {
    // A request by number names an entry, an episode and an audio:
    // nothing in it reads the show's rating (decision 14).
    let plain = kitsu().await;
    let (state, [first, _], _) = seated(&plain, true, &[]);
    let rated = kitsu_rated_for_adults().await;
    let (rated_state, [rated_first, _], _) = seated(&rated, true, &[]);
    let answer = answered(&test_router(Arc::clone(&state)), "/api/availability", ASKED).await;
    let rated_answer = answered(
        &test_router(Arc::clone(&rated_state)),
        "/api/availability",
        ASKED,
    )
    .await;
    assert_eq!(said(rated_answer), said(answer));
    assert_eq!(rated_first.asked(), first.asked());
    assert_eq!(rated_first.asked(), vec![(1, 2)]);
}
