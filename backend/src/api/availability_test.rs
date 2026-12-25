//! The check's routes in each mode. With the switch off they are the
//! released handlers, held to them byte for byte; with it on they
//! answer what the sources offer.

use axum::body::Body;
use axum::http::{Request, StatusCode};
use axum::response::Response;
use axum::routing::post;
use axum::Router;
use http_body_util::BodyExt;
use serde_json::{json, Value};
use tower::ServiceExt;
use wiremock::matchers::{method, path};
use wiremock::{Mock, MockServer, ResponseTemplate};

use super::*;
use crate::api::refill::REFILL_HEADER;
use crate::api::test_router;
use crate::offer::answer::tests::{page, seat, show, Fake, Says};
use crate::offer::mode::decided;
use crate::offer::testing::state_providing;
use crate::provider_set::ProviderSet;
use crate::scraper::table_provider::TableProvider;
use crate::scratch::Scratch;
use crate::sources::{registry, Ceiling};

const MASTER: &str = "https://cdn.invalid/show-1/master.m3u8";

/// Kitsu answering for show 1: two episodes, finished, alone on
/// MyAnimeList's entry 1.
pub(super) async fn kitsu() -> MockServer {
    let server = MockServer::start().await;
    let entry = json!({
        "data": { "id": "1", "type": "anime", "attributes": {
            "canonicalTitle": "Show 1", "titles": { "en_jp": "Show 1" }, "abbreviatedTitles": [],
            "slug": "show-1", "synopsis": "", "startDate": "1998-04-03", "endDate": "1998-04-10",
            "episodeCount": 2, "subtype": "TV", "status": "finished",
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
            "subtype": "TV" } }],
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

/// A state whose one listed site is a table holding show 1's two
/// episodes, asking Kitsu at `kitsu`, with the switch `on` or off.
/// AniList's answer of who records MyAnimeList's entry 1 is kept, so
/// nothing is asked of AniList.
fn state(kitsu: &MockServer, on: bool) -> (Scratch<Arc<AppState>>, Arc<TableProvider>) {
    let walk = registry::legacy_walk();
    let table = Arc::new(
        TableProvider::one_show(
            "Show 1",
            ("show-1-7", "Show 1"),
            &[(7001, 1), (7002, 2)],
            &[7001, 7002],
            MASTER,
        )
        .answering_as(walk[0]),
    );
    let providers = ProviderSet::listing(walk).with_stub(Arc::clone(&table));
    let state = state_providing(&kitsu.uri(), decided(on), providers);
    crate::cache::meta_cache_put(
        &state.cache_pool,
        &format!("{}1", crate::cache::families::ANILIST_MEDIA_RECORDING_MAL),
        "",
        3600,
    )
    .expect("seed AniList's media for the entry");
    (state, table)
}

pub(super) const ASKED: &str = r#"{"title":"Show 1","mode":"sub","kitsu_id":"1","episode_count":2,"subtype":"TV","year":1998,"status":"finished"}"#;

pub(super) fn with(extra: &Value) -> String {
    let mut asked: Value = serde_json::from_str(ASKED).expect("the question");
    for (key, value) in extra.as_object().expect("an object") {
        asked[key] = value.clone();
    }
    asked.to_string()
}

pub(super) async fn send(router: &Router, uri: &str, body: &str) -> Response {
    router
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri(uri)
                .header("content-type", "application/json")
                .body(Body::from(body.to_owned()))
                .expect("req"),
        )
        .await
        .expect("oneshot")
}

/// Everything of a response a page can tell apart.
#[derive(Debug, PartialEq, Eq)]
pub(super) struct Told {
    pub(super) status: StatusCode,
    kind: Option<String>,
    refills: Option<String>,
    body: Vec<u8>,
}

pub(super) async fn told(response: Response) -> Told {
    let header = |name: &str| {
        response
            .headers()
            .get(name)
            .and_then(|v| v.to_str().ok())
            .map(str::to_string)
    };
    Told {
        status: response.status(),
        kind: header("content-type"),
        refills: header(REFILL_HEADER),
        body: response
            .into_body()
            .collect()
            .await
            .expect("the body")
            .to_bytes()
            .to_vec(),
    }
}

pub(super) async fn answered(router: &Router, uri: &str, body: &str) -> Value {
    let told = told(send(router, uri, body).await).await;
    assert_eq!(told.status, StatusCode::OK, "{uri} {body}");
    serde_json::from_slice(&told.body).expect("a JSON answer")
}

/// Every key the cache holds.
pub(super) fn rows(state: &AppState) -> Vec<String> {
    crate::cache::meta_cache_entries_prefix(&state.cache_pool, "")
        .expect("rows")
        .into_iter()
        .map(|(key, _)| key)
        .collect()
}

fn of_the_sources(rows: &[String]) -> Vec<&String> {
    rows.iter()
        .filter(|key| key.starts_with("foundation:"))
        .collect()
}

async fn asked_of(kitsu: &MockServer) -> Vec<String> {
    kitsu
        .received_requests()
        .await
        .expect("requests")
        .iter()
        .map(|request| request.url.path().to_string())
        .collect()
}

/// The released handlers alone, as the routes were before they
/// branched.
pub(super) fn released(state: Arc<AppState>) -> Router {
    Router::new()
        .route("/api/availability", post(crate::api::post_availability))
        .route(
            "/api/availability/batch",
            post(crate::api::post_availability_batch),
        )
        .with_state(state)
}

const BATCH: &str = r#"{"kitsu_ids":["1","2"],"mode":"sub"}"#;

#[tokio::test]
async fn with_the_switch_off_both_routes_are_the_released_handlers_byte_for_byte() {
    // Twins: the same site, the same Kitsu, the same cache. One is
    // asked through the app's routes, the other through the released
    // handlers with nothing in front of them.
    let (kitsu_a, kitsu_b) = (kitsu().await, kitsu().await);
    let ((state_a, table_a), (state_b, table_b)) = (state(&kitsu_a, false), state(&kitsu_b, false));
    let (app, bare) = (
        test_router(Arc::clone(&state_a)),
        released(Arc::clone(&state_b)),
    );

    let questions = [
        BATCH.to_string(),
        with(&json!({ "background": true })),
        ASKED.to_string(),
        // What the video sources' mode reads of a question is not
        // read here.
        with(&json!({ "last_watched": "1", "left_part_way": true, "playing": "2" })),
        with(&json!({ "bypass_cache": true })),
        with(&json!({ "mode": "dub" })),
        r#"{"mode":"sub"}"#.to_string(),
        r#"{"title":"Show 1","mode":"sub","episode_count":"two"}"#.to_string(),
        "not json".to_string(),
        BATCH.to_string(),
        r#"{"kitsu_ids":"1"}"#.to_string(),
    ];
    for question in &questions {
        let uri = if question.contains("kitsu_ids") {
            "/api/availability/batch"
        } else {
            "/api/availability"
        };
        let (ours, theirs) = (
            told(send(&app, uri, question).await).await,
            told(send(&bare, uri, question).await).await,
        );
        assert_eq!(
            ours,
            theirs,
            "{question}: {} / {}",
            String::from_utf8_lossy(&ours.body),
            String::from_utf8_lossy(&theirs.body)
        );
        assert_eq!(ours.refills, None);
    }

    // The site was asked the same, Kitsu the same, and the cache
    // holds the same rows: none of them the video sources'.
    assert!(!table_a.asked().is_empty(), "the site was never asked");
    assert_eq!(table_a.asked(), table_b.asked());
    assert_eq!(asked_of(&kitsu_a).await, asked_of(&kitsu_b).await);
    let kept = rows(&state_a);
    assert_eq!(kept, rows(&state_b));
    assert_eq!(of_the_sources(&kept), Vec::<&String>::new());
}

#[tokio::test]
async fn with_the_switch_on_the_check_answers_what_the_sources_offer() {
    let kitsu = kitsu().await;
    let (state, table) = state(&kitsu, true);
    let app = test_router(Arc::clone(&state));

    // A card's check asks the sources in turn: here only the list,
    // which has the show.
    let card = answered(
        &app,
        "/api/availability",
        &with(&json!({ "background": true })),
    )
    .await;
    assert_eq!(card["available"], true);
    assert!(card.get("unsettled").is_none(), "{card}");
    assert!(!table.asked().is_empty(), "the card's check asked nobody");

    let told_first = told(send(&app, "/api/availability", ASKED).await).await;
    assert_eq!(told_first.status, StatusCode::OK);
    assert_eq!(told_first.refills, None, "nothing was left running");
    let first: Value = serde_json::from_slice(&told_first.body).expect("a JSON answer");
    assert_eq!(first["available"], true);
    assert_eq!(first["episode_count"], 2);
    assert_eq!(first["known_upto"], 2);
    assert_eq!(first["extra_episodes"], json!([]));
    assert_eq!(first["withheld"], json!([]));
    assert_eq!(first["also_playable"], json!([]));
    assert_eq!(first["pending"], false);
    assert!(first["revision"].is_string());
    // The answer names no source, and says nothing of which one
    // counted, or of where the viewer goes: the steps route says that.
    let fields = first.as_object().expect("an object");
    for gone in [
        "provider",
        "episode_count_approximate",
        "gate_refused",
        "resume",
        "around",
        "download",
        "other_audio",
    ] {
        assert!(!fields.contains_key(gone), "{gone}: {first}");
    }

    // The catalogue was read for the show, and the source's own fact
    // kept under the key the released check keeps it by.
    assert!(asked_of(&kitsu).await.contains(&"/anime/1".to_string()));
    let kept = rows(&state);
    assert!(!of_the_sources(&kept).is_empty(), "{kept:?}");
    let key = crate::commands::availability::cache_key("1", "sub");
    assert!(kept.contains(&key), "{kept:?}");

    // Kept facts settle the next check, the card's and the batch.
    let (site, catalogue) = (table.asked(), asked_of(&kitsu).await);
    let again = answered(&app, "/api/availability", ASKED).await;
    assert_eq!(again, first);
    let card = answered(
        &app,
        "/api/availability",
        &with(&json!({ "background": true })),
    )
    .await;
    assert_eq!(card["episode_count"], 2);
    let batch = answered(&app, "/api/availability/batch", BATCH).await;
    assert_eq!(
        batch,
        json!({ "cached": { "1": true }, "playable_episode_counts": { "1": 2 } })
    );
    assert_eq!(table.asked(), site);
    assert_eq!(asked_of(&kitsu).await, catalogue);

    // Where the viewer stands is not the check's question: a question
    // that names it is answered as one that does not.
    let placed = with(&json!({ "last_watched": "1", "playing": "1" }));
    let placed = answered(&app, "/api/availability", &placed).await;
    assert_eq!(placed, first);
    assert_eq!(table.asked(), site);

    // A viewer's ask to check again asks the site again.
    let rechecked = with(&json!({ "bypass_cache": true }));
    let rechecked = answered(&app, "/api/availability", &rechecked).await;
    assert_eq!(rechecked["episode_count"], 2);
    assert!(table.asked().len() > site.len());

    // A question the released check refuses is refused here.
    for refused in [r#"{"mode":"sub"}"#, "not json"] {
        let status = send(&app, "/api/availability", refused).await.status();
        assert!(status.is_client_error(), "{refused}: {status}");
    }
}

#[tokio::test]
async fn a_check_again_the_site_does_not_answer_says_nobody_did_and_the_kept_row_stands() {
    let kitsu = kitsu().await;
    // What a site that answered left in the cache...
    let (seeded, _) = state(&kitsu, true);
    let first = answered(
        &test_router(Arc::clone(&seeded)),
        "/api/availability",
        ASKED,
    )
    .await;
    assert_eq!(first["episode_count"], 2);
    // ...is what a launch whose site is down starts with.
    let walk = registry::legacy_walk();
    let site = Arc::new(TableProvider::unreachable().answering_as(walk[0]));
    let providers = ProviderSet::listing(walk).with_stub(Arc::clone(&site));
    let state = state_providing(&kitsu.uri(), decided(true), providers);
    let kept = crate::cache::meta_cache_entries_prefix(&seeded.cache_pool, "").expect("rows");
    for (key, body) in kept {
        crate::cache::meta_cache_put(&state.cache_pool, &key, &body, 3600).expect("a row");
    }
    let app = test_router(Arc::clone(&state));

    // The kept row settles a page's check, and the site is not asked.
    let page = answered(&app, "/api/availability", ASKED).await;
    assert_eq!(page["available"], true);
    assert_eq!(page["episode_count"], 2);
    assert_eq!(site.asked(), []);

    // A viewer's ask to check again asks the site, which does not
    // answer. The answer is that nobody did: the kept count is the
    // claim the click questions, and is not handed back as the
    // site's word.
    let rechecked = with(&json!({ "bypass_cache": true }));
    let rechecked = answered(&app, "/api/availability", &rechecked).await;
    assert!(!site.asked().is_empty(), "the site was never asked");
    assert_eq!(rechecked["available"], false);
    assert_eq!(rechecked["unsettled"], "unanswered");
    assert_eq!(rechecked["episode_count"], Value::Null);
    assert_eq!(rechecked["pending"], false);

    // The failed ask took nothing back, and put the source down: the
    // next check asks its site nothing, and the row, still kept,
    // answers as far as it was seen, withheld while the site cannot
    // be asked.
    let asked = site.asked().len();
    let after = answered(&app, "/api/availability", ASKED).await;
    assert_eq!(site.asked().len(), asked, "a source that is down was asked");
    assert_eq!(after["available"], false);
    assert_eq!(after["known_upto"], 2);
    assert_eq!(
        after["withheld"],
        json!([{ "from": 1, "to": 2, "reason": "source_unreachable" }])
    );

    // An answer from its site, as a trial that answers records it,
    // brings it up, and the row answers the next check as it did.
    let listing = registry::descriptors()
        .find(|d| d.addressing == crate::sources::Addressing::ByOwnListing)
        .expect("a source with a list of its own")
        .id;
    crate::sources::health::record(
        &state.cache_pool,
        listing,
        crate::sources::health::Outcome::Answered,
        crate::sources::facts::now(),
    );
    let up = answered(&app, "/api/availability", ASKED).await;
    assert_eq!(up["available"], true);
    assert_eq!(up["episode_count"], 2);
}

#[tokio::test]
async fn a_listing_site_that_fails_a_pages_check_is_not_asked_again_while_it_is_down() {
    let kitsu = kitsu().await;
    let walk = registry::legacy_walk();
    let site = Arc::new(TableProvider::unreachable().answering_as(walk[0]));
    let providers = ProviderSet::listing(walk).with_stub(Arc::clone(&site));
    let state = state_providing(&kitsu.uri(), decided(true), providers);
    crate::cache::meta_cache_put(
        &state.cache_pool,
        &format!("{}1", crate::cache::families::ANILIST_MEDIA_RECORDING_MAL),
        "",
        3600,
    )
    .expect("seed AniList's media for the entry");
    let listing = registry::descriptors()
        .find(|d| d.addressing == crate::sources::Addressing::ByOwnListing)
        .expect("a source with a list of its own")
        .id;
    let app = test_router(Arc::clone(&state));

    // Nothing is kept and nothing else plays: the page waits on the
    // site, which does not answer.
    let first = answered(&app, "/api/availability", ASKED).await;
    assert_eq!(first["available"], false);
    let asked = site.asked().len();
    assert!(asked > 0, "the site was never asked");
    assert!(
        matches!(
            crate::sources::health::kept(&state.cache_pool, listing),
            crate::sources::health::Health::Down { .. }
        ),
        "{:?}",
        crate::sources::health::kept(&state.cache_pool, listing)
    );

    // Down, the source is seated as one that cannot be asked: the
    // next page's check, and the one after, ask its site nothing.
    for _ in 0..2 {
        let again = answered(&app, "/api/availability", ASKED).await;
        assert_eq!(again["available"], false);
    }
    assert_eq!(site.asked().len(), asked, "a source that is down was asked");
}

#[tokio::test]
async fn an_answer_ahead_of_a_reading_carries_its_ticket_and_the_wait_route_says_when_it_lands() {
    let kitsu = MockServer::start().await;
    let (state, _) = state(&kitsu, true);
    let app = test_router(Arc::clone(&state));
    let (first, slow) = (
        Fake::numbered(0, Says::Reach(1)),
        Fake::listing(Says::Reach(2)),
    );
    let seated = [seat(&first), seat(&slow)];
    let show = show(Ceiling::Unknown);

    let shut = slow.hold_back().await;
    let asked = page();
    let ahead =
        told(served(crate::offer::answer::answer(&state, &asked, &show, &seated)).await).await;
    let offer: Value = serde_json::from_slice(&ahead.body).expect("a JSON answer");
    assert_eq!(offer["episode_count"], 1);
    assert_eq!(offer["pending"], true);
    let ticket: u64 = ahead
        .refills
        .expect("the answer carries a ticket")
        .parse()
        .expect("one ticket");

    drop(shut);
    let waited = json!({ "tickets": [ticket] }).to_string();
    let ended = answered(&app, "/api/refills/wait", &waited).await;
    assert_eq!(ended, json!([{ "ticket": ticket, "landed": true }]));

    // The page reads once more, and nothing is left to wait for.
    let landed =
        told(served(crate::offer::answer::answer(&state, &asked, &show, &seated)).await).await;
    let offer: Value = serde_json::from_slice(&landed.body).expect("a JSON answer");
    assert_eq!(offer["episode_count"], 2);
    assert_eq!(offer["pending"], false);
    assert_eq!(landed.refills, None);
}

#[path = "availability_seed_test.rs"]
mod seed_tests;
