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
    seated_holding(kitsu, on, off, &[1, 2])
}

/// As [`seated`], each site stood in holding episodes `held` of
/// show 1's entry.
fn seated_holding(
    kitsu: &MockServer,
    on: bool,
    off: &[SourceId],
    held: &[u32],
) -> (
    Scratch<Arc<AppState>>,
    [Arc<StoodIn>; 2],
    Arc<TableProvider>,
) {
    let table = TableProvider::one_show(
        "Show 1",
        ("show-1-7", "Show 1"),
        &[(7001, 1), (7002, 2)],
        &[7001, 7002],
        "https://cdn.invalid/show-1/master.m3u8",
    );
    seated_with(kitsu, on, off, held, table)
}

/// As [`seated_holding`], the listing source's site `table`.
pub(super) fn seated_with(
    kitsu: &MockServer,
    on: bool,
    off: &[SourceId],
    held: &[u32],
    table: TableProvider,
) -> (
    Scratch<Arc<AppState>>,
    [Arc<StoodIn>; 2],
    Arc<TableProvider>,
) {
    let walk = registry::legacy_walk();
    let table = Arc::new(table.answering_as(walk[0]));
    let sites = [
        Arc::new(StoodIn::holding(1, held.iter().copied())),
        Arc::new(StoodIn::holding(1, held.iter().copied())),
    ];
    let mut providers = ProviderSet::listing(walk)
        .with_stub(Arc::clone(&table))
        .with_card_pacing(
            std::time::Duration::ZERO,
            crate::sources::by_number::pacer::CARD_BUDGET,
        );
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
async fn where_the_others_reach_the_count_a_viewer_is_told_the_same_of_off_and_down() {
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
    // nothing in it reads the show's rating.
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

/// The listing source's id.
fn listing() -> SourceId {
    ORDER
        .iter()
        .copied()
        .find(|id| id.descriptor().addressing == crate::sources::Addressing::ByOwnListing)
        .expect("a source has a list of its own")
}

/// The question a card on a list of shows, Continue's included, asks.
fn card() -> String {
    with(&json!({ "background": true }))
}

const BATCH: &str = r#"{"kitsu_ids":["1"],"mode":"sub"}"#;

#[tokio::test]
async fn a_cards_check_asks_the_first_source_for_the_shows_first_episode_and_stops_at_a_yes() {
    // Continue's background check is a card's check: it reaches the
    // sources asked by number as every card does (design 6.2), so a
    // Continue card nobody has opened is no longer left unknown.
    let kitsu = kitsu().await;
    let (state, [first, second], table) = seated(&kitsu, true, &[]);
    let app = test_router(Arc::clone(&state));
    let answer = answered(&app, "/api/availability", &card()).await;
    assert_eq!(answer["available"], true);
    assert!(answer.get("unsettled").is_none(), "{answer}");
    assert_eq!(first.asked(), vec![(1, 1)]);
    assert!(second.asked().is_empty());
    assert_eq!(table.asked(), []);
    // Kept as the source's own fact: the batch now lists the show,
    // and a card asked again asks nobody.
    let batch = answered(&app, "/api/availability/batch", BATCH).await;
    assert_eq!(batch["cached"], json!({ "1": true }));
    answered(&app, "/api/availability", &card()).await;
    assert_eq!(first.asked(), vec![(1, 1)]);
}

#[tokio::test]
async fn a_card_every_source_denies_is_told_no_and_the_batch_lists_it_so() {
    let kitsu = kitsu().await;
    let (state, [first, second], _) = seated_holding(&kitsu, true, &[listing()], &[]);
    let app = test_router(Arc::clone(&state));
    let answer = answered(&app, "/api/availability", &card()).await;
    assert_eq!(answer["available"], false);
    assert!(answer.get("unsettled").is_none(), "{answer}");
    assert_eq!(
        (first.asked(), second.asked()),
        (vec![(1, 1)], vec![(1, 1)])
    );
    let batch = answered(&app, "/api/availability/batch", BATCH).await;
    assert_eq!(batch["cached"], json!({ "1": false }));
}

/// The show page's Check again is what lets a card's kept no go early:
/// the no a card's check keeps stands for a week, and a site that has
/// added the show since is seen at once only by a check again. What the
/// check again finds is what the batch behind search and Home's rows
/// reads next, and what the sources keep of the show: a card asked
/// again with the check again's answer row gone is answered yes, the
/// site asked nothing more.
#[tokio::test]
async fn a_check_again_that_finds_the_show_is_what_the_cards_read_next() {
    let kitsu = kitsu().await;
    let (state, [first, second], _) = seated_holding(&kitsu, true, &[listing()], &[]);
    let app = test_router(Arc::clone(&state));
    assert_eq!(
        answered(&app, "/api/availability", &card()).await["available"],
        false
    );
    let batch = answered(&app, "/api/availability/batch", BATCH).await;
    assert_eq!(batch["cached"], json!({ "1": false }));
    // The first site has added the show since; the kept no has most of
    // its week to run.
    first.now_holding(1, [1, 2]);
    let rechecked = with(&json!({ "bypass_cache": true }));
    let again = answered(&app, "/api/availability", &rechecked).await;
    assert_eq!(again["available"], true, "{again}");
    assert_eq!(again["episode_count"], 2, "{again}");
    let batch = answered(&app, "/api/availability/batch", BATCH).await;
    assert_eq!(batch["cached"], json!({ "1": true }));
    // The card asked again is answered from what the sources keep of
    // the show, not from the check again's answer row: that row gone,
    // a kept no the check again left standing would answer no.
    crate::cache::meta_cache_delete(
        &state.cache_pool,
        &crate::commands::availability::cache_key("1", "sub"),
    )
    .expect("the answer row removed");
    let asked = (first.asked(), second.asked());
    let card_again = answered(&app, "/api/availability", &card()).await;
    assert_eq!(card_again["available"], true, "{card_again}");
    assert!(card_again.get("unsettled").is_none(), "{card_again}");
    assert_eq!((first.asked(), second.asked()), asked);
}

/// A card's check that notes a hole answers with the count of changes
/// to what the steps read moved past the one said before it, so the
/// renderer drops the steps answers it kept
/// ([`crate::api::FACTS_HEADER`]).
#[tokio::test]
async fn a_cards_check_that_notes_a_hole_says_what_the_steps_read_changed() {
    let kitsu = kitsu().await;
    let (state, _, _) = seated_holding(&kitsu, true, &[listing()], &[]);
    let app = test_router(Arc::clone(&state));
    let facts = crate::api::facts_header_tests::facts_of;
    let before = facts(&send(&app, "/api/availability/batch", BATCH).await);
    let checked = send(&app, "/api/availability", &card()).await;
    assert!(facts(&checked) > before);
}

#[tokio::test]
async fn a_card_a_down_source_could_not_answer_for_is_not_known_and_absent_from_the_batch() {
    let kitsu = kitsu().await;
    let [first_id, _] = by_number();
    let (state, [first, second], _) = seated_holding(&kitsu, true, &[listing()], &[]);
    down(&state, first_id, crate::sources::facts::now());
    let app = test_router(Arc::clone(&state));
    let answer = answered(&app, "/api/availability", &card()).await;
    assert_eq!(answer["available"], false);
    assert_eq!(answer["unsettled"], "unanswered");
    assert!(first.asked().is_empty());
    assert_eq!(second.asked(), vec![(1, 1)]);
    let batch = answered(&app, "/api/availability/batch", BATCH).await;
    assert_eq!(batch["cached"], json!({}));
}

#[tokio::test]
async fn with_the_switch_off_a_cards_check_asks_no_source_by_number_and_keeps_nothing_of_theirs() {
    let kitsu = kitsu().await;
    let (state, [first, second], _) = seated(&kitsu, false, &[]);
    let app = test_router(Arc::clone(&state));
    answered(&app, "/api/availability", &card()).await;
    answered(&app, "/api/availability/batch", BATCH).await;
    assert!(first.asked().is_empty() && second.asked().is_empty());
    let kept = rows(&state);
    for family in ["source-carried:", "source-reach:", "foundation:"] {
        assert!(
            kept.iter().all(|key| !key.starts_with(family)),
            "{family}: {kept:?}"
        );
    }
}

/// What the warm queue is handed for show 1.
pub(super) fn warmed() -> Vec<crate::commands::availability::AvailabilityArgs> {
    vec![serde_json::from_str(ASKED).expect("the question")]
}

#[tokio::test]
async fn the_warm_checks_each_row_as_a_card_does() {
    let kitsu = kitsu().await;
    let (state, [first, second], table) = seated(&kitsu, true, &[]);
    crate::commands::availability::warm(Arc::clone(&state), warmed()).await;
    assert_eq!(first.asked(), vec![(1, 1)]);
    assert!(second.asked().is_empty());
    assert_eq!(table.asked(), []);
    let app = test_router(Arc::clone(&state));
    let batch = answered(&app, "/api/availability/batch", BATCH).await;
    assert_eq!(batch["cached"], json!({ "1": true }));
    // A row the sources already settled is asked of nobody again.
    crate::commands::availability::warm(Arc::clone(&state), warmed()).await;
    assert_eq!(first.asked(), vec![(1, 1)]);
}

#[tokio::test]
async fn with_the_switch_off_the_warm_is_the_released_warm() {
    let kitsu = kitsu().await;
    let (state, [first, second], table) = seated(&kitsu, false, &[]);
    crate::commands::availability::warm(Arc::clone(&state), warmed()).await;
    assert!(first.asked().is_empty() && second.asked().is_empty());
    assert!(
        !table.asked().is_empty(),
        "the released warm asked its site"
    );
    let kept = rows(&state);
    let key = crate::commands::availability::cache_key("1", "sub");
    assert!(kept.contains(&key), "{kept:?}");
    for family in ["source-carried:", "source-reach:", "foundation:"] {
        assert!(
            kept.iter().all(|key| !key.starts_with(family)),
            "{family}: {kept:?}"
        );
    }
}

#[path = "availability_card_chain_test.rs"]
mod chain;
