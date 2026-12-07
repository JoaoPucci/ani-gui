//! The one read the franchise page makes for its banner: the detail of
//! the show the page is named for, when nothing the app holds gives
//! that show a wide image. Over a mocked Kitsu and a mocked AniList,
//! each case counts what was asked of both.
//!
//! The read is the one the show's own page makes, kept in the same
//! row for the same time, so the cases also hold that the show's page
//! costs nothing afterwards, and that an answer of "no banner" is not
//! asked for again while that row lasts.
//!
//! The page's answer waits for the read no longer than a cap
//! (`franchise_art::LEAD_ART_WAIT_CAP`). The cases about what the read
//! finds give it a wait no case outlasts ([`NO_CAP`]), so the answer
//! they read is the read's, however slow the machine. The cases about
//! the cap hold AniList's answer at a gate and run the page's answer
//! on a clock that stands still until the request is held, so the
//! cap, and nothing the machine did, is what ends the wait.

use std::sync::Arc;
use std::time::Duration;

use serde_json::{json, Value};
use wiremock::matchers::{method, path, query_param};
use wiremock::{Mock, MockServer, ResponseTemplate};

use super::hero_tests::{
    cover, kitsu, listing, page as routed, poster, remember_banner, seed_detail, seed_sc, state,
    BANNER, SC, TODAY, TV,
};
use crate::app::AppState;
use crate::cache::{meta_cache_get, meta_cache_put};
use crate::commands::franchise_art::LEAD_ART_WAIT_CAP;
use crate::commands::kitsu::{anime_detail_key, detail_read_out};
use crate::held::{frozen_until, gate, until, Held};

/// A wait for the read that no case outlasts: the read's own end is
/// what the answer waits for.
const NO_CAP: Duration = Duration::from_secs(600);

/// The metadata client's timeout on one request
/// (`proxy::upstream::build_meta_client`).
const CLIENT_TIMEOUT: Duration = Duration::from_secs(30);

const DETAIL_FIXTURE: &[u8] =
    include_bytes!("../../../tests/fixtures/kitsu/anime_one_piece_detail.json");

/// The id AniList knows the 2012 series by, as Kitsu's mappings give it.
const ANILIST_ID: u32 = 14_719;

/// Kitsu also answering the 2012 series' mappings, naming `anilist` as
/// the id AniList knows it by, or no id at all.
async fn serve_mappings(server: &MockServer, anilist: Option<u32>) {
    let included: Vec<Value> = anilist
        .iter()
        .map(|id| {
            json!({ "id": "1", "type": "mappings", "attributes": {
                "externalSite": "anilist/anime", "externalId": id.to_string() } })
        })
        .collect();
    let mappings = json!({
        "data": { "id": TV, "type": "anime", "attributes": { "canonicalTitle": "x" } },
        "included": included,
    });
    Mock::given(method("GET"))
        .and(path(format!("/anime/{TV}")))
        .and(query_param("include", "mappings"))
        .respond_with(ResponseTemplate::new(200).set_body_json(mappings))
        .with_priority(1)
        .mount(server)
        .await;
}

/// Kitsu also answering the 2012 series' own detail, with no cover, on
/// top of the listings `server` already answers. The mappings are
/// mounted apart ([`serve_mappings`]), ahead of this by priority.
async fn serve_detail_alone(server: &MockServer, status: &str) {
    let mut detail: Value = serde_json::from_slice(DETAIL_FIXTURE).expect("fixture");
    detail["data"]["id"] = json!(TV);
    detail["data"]["attributes"]["coverImage"] = Value::Null;
    detail["data"]["attributes"]["status"] = json!(status);
    Mock::given(method("GET"))
        .and(path(format!("/anime/{TV}")))
        .respond_with(
            ResponseTemplate::new(200)
                .insert_header("content-type", "application/vnd.api+json")
                .set_body_json(detail),
        )
        .mount(server)
        .await;
}

/// The detail, and the mappings naming the id AniList knows it by.
async fn serve_detail(server: &MockServer, status: &str) {
    serve_mappings(server, Some(ANILIST_ID)).await;
    serve_detail_alone(server, status).await;
}

/// AniList answering every lookup with `reply`.
async fn anilist(reply: ResponseTemplate) -> MockServer {
    let server = MockServer::start().await;
    Mock::given(method("POST"))
        .respond_with(reply)
        .mount(&server)
        .await;
    server
}

fn with_banner() -> ResponseTemplate {
    ResponseTemplate::new(200)
        .set_body_json(json!({ "data": { "Media": { "bannerImage": BANNER } } }))
}

fn with_no_banner() -> ResponseTemplate {
    ResponseTemplate::new(404).set_body_string(crate::meta::anilist_media::ANILIST_NOT_FOUND_BODY)
}

/// What Kitsu was asked, in order: a listing by its path, the 2012
/// series' detail as `detail`, its mappings as `mappings`.
async fn asked_of_kitsu(kitsu: &MockServer) -> Vec<String> {
    let mut asked: Vec<String> = kitsu
        .received_requests()
        .await
        .expect("recorded")
        .iter()
        .map(|r| {
            if r.url.path() != format!("/anime/{TV}") {
                r.url.path().to_string()
            } else if r
                .url
                .query()
                .is_some_and(|q| q.contains("include=mappings"))
            {
                "mappings".to_string()
            } else {
                "detail".to_string()
            }
        })
        .collect();
    asked.sort();
    asked
}

/// How many times Kitsu was asked for `what`: `detail` or `mappings`.
async fn times_asked(kitsu: &MockServer, what: &str) -> usize {
    let asked = asked_of_kitsu(kitsu).await;
    asked.iter().filter(|a| *a == what).count()
}

/// The retries waiting to ask for the 2012 series' detail again, as a
/// page served that show now would be handed them. Every read here is
/// made as the franchise route makes it, outside the scope a show's
/// detail and episodes routes open to collect such tickets
/// (`api/refill.rs`), and a read made outside it queues none: that is
/// what an empty answer holds. Were the franchise route to open that
/// scope, these cases would not see it.
async fn retries_waiting(state: &AppState, anilist: &MockServer) -> Vec<u64> {
    let uri = anilist.uri();
    let ((), waiting) = crate::commands::held_fill::collect(async {
        crate::commands::held_fill::note_pending(
            state,
            crate::commands::held_fill::Fill::Detail,
            TV,
            Some(&uri),
        );
    })
    .await;
    waiting
}

async fn asked_of_anilist(anilist: &MockServer) -> usize {
    anilist.received_requests().await.expect("recorded").len()
}

fn listings() -> Vec<String> {
    vec![
        format!("/anime/{TV}/media-relationships"),
        format!("/anime/{SC}/media-relationships"),
    ]
}

/// The listings, then one read of the detail and its mappings.
fn listings_and_one_read() -> Vec<String> {
    let mut asked = listings();
    asked.extend(["detail".to_string(), "mappings".to_string()]);
    asked.sort();
    asked
}

/// The franchise page's answer for `id`, its banner lookups aimed at
/// `anilist`, waiting for its read to the read's end. An error here
/// fails the case: the page answers whatever the read met.
async fn page(state: &Arc<AppState>, id: &str, anilist: &MockServer) -> Value {
    page_within(state, id, anilist, NO_CAP).await
}

/// [`page`], waiting for its read no longer than `cap`.
async fn page_within(
    state: &Arc<AppState>,
    id: &str,
    anilist: &MockServer,
    cap: Duration,
) -> Value {
    let view = crate::commands::watch_order::franchise_page_within(
        state,
        id,
        TODAY,
        Some(&anilist.uri()),
        cap,
    )
    .await
    .expect("the page answers");
    serde_json::to_value(&view).expect("json")["page"].clone()
}

/// AniList holding every lookup at a gate, then answering `reply`.
///
/// The server comes back before the gate, for the caller to declare
/// in that order: the gate is then dropped first however the case
/// ends, and a case that fails while the answer is held lets it go
/// before the server's own drop waits on it (`crate::held::Held`).
async fn anilist_held(reply: ResponseTemplate) -> (MockServer, crate::held::Gate) {
    let server = MockServer::start().await;
    let (hold, gate) = gate();
    Mock::given(method("POST"))
        .respond_with(Held::new(hold, reply))
        .mount(&server)
        .await;
    (server, gate)
}

/// The page's answer under the cap the route gives it, with AniList's
/// answer held: the clock stands still until the lookup is at the
/// hold, so the cap is what ends the wait, at the cap exactly.
async fn page_at_the_cap(
    state: &Arc<AppState>,
    anilist: &MockServer,
    gate: &crate::held::Gate,
) -> Value {
    // Bounded twice over, so an answer that waits for the read fails
    // here, by name, instead of waiting on the held lookup for ever.
    let answer = tokio::time::timeout(
        2 * LEAD_ART_WAIT_CAP,
        page_within(state, SC, anilist, LEAD_ART_WAIT_CAP),
    );
    frozen_until(answer, gate.asked())
        .await
        .ended_by(LEAD_ART_WAIT_CAP, "the franchise page's answer")
        .expect("the cap ends the wait, not the read")
}

fn draws_the_poster(page: &Value) {
    assert_eq!(page["hero"]["cover_image"], Value::Null);
    assert_eq!(page["hero"]["anilist_banner"], Value::Null);
    assert!(
        page["hero"]["poster_image"].is_object(),
        "the poster is drawn"
    );
}

fn stored_detail(state: &AppState) -> Option<Value> {
    meta_cache_get(&state.cache_pool, &anime_detail_key(TV))
        .expect("cache")
        .map(|body| serde_json::from_str(&body).expect("a detail"))
}

/// The banner in the cover's place, as the show's own detail carries it.
fn banner_as_cover() -> Value {
    json!({ "tiny": null, "small": null, "large": BANNER, "original": BANNER })
}

/// A show Kitsu has a cover for is drawn from the listing: nothing is
/// read for it.
#[tokio::test]
async fn a_lead_with_a_kitsu_cover_costs_no_read() {
    let td = tempfile::tempdir().expect("td");
    let kitsu = kitsu(&poster(TV), &cover(TV)).await;
    serve_detail(&kitsu, "finished").await;
    let anilist = anilist(with_banner()).await;
    let state = Arc::new(state(&td, &kitsu));
    seed_sc(&state);

    let page = page(&state, SC, &anilist).await;
    assert_eq!(page["hero"]["cover_image"], cover(TV));
    assert_eq!(asked_of_kitsu(&kitsu).await, listings());
    assert_eq!(asked_of_anilist(&anilist).await, 0);
    assert_eq!(stored_detail(&state), None);
}

/// A show whose stored detail holds a banner is drawn from it: nothing
/// is read for it.
#[tokio::test]
async fn a_lead_whose_stored_detail_holds_a_banner_costs_no_read() {
    let td = tempfile::tempdir().expect("td");
    let kitsu = kitsu(&poster(TV), &Value::Null).await;
    serve_detail(&kitsu, "finished").await;
    let anilist = anilist(with_banner()).await;
    let state = Arc::new(state(&td, &kitsu));
    seed_sc(&state);
    let filled = json!({
        "anilist_banner": BANNER, "cover_image": banner_as_cover(), "poster_image": poster(TV),
    });
    seed_detail(&state, TV, "2012-10-06", &filled);

    assert_eq!(page(&state, SC, &anilist).await["hero"], filled);
    assert_eq!(asked_of_kitsu(&kitsu).await, listings());
    assert_eq!(asked_of_anilist(&anilist).await, 0);
}

/// A show the trending row already brought a banner for is drawn from
/// that: nothing is read for it.
#[tokio::test]
async fn a_lead_the_app_remembers_a_banner_for_costs_no_read() {
    let td = tempfile::tempdir().expect("td");
    let kitsu = kitsu(&poster(TV), &Value::Null).await;
    serve_detail(&kitsu, "finished").await;
    let anilist = anilist(with_banner()).await;
    let state = Arc::new(state(&td, &kitsu));
    seed_sc(&state);
    remember_banner(&state, TV, BANNER);

    let page = page(&state, SC, &anilist).await;
    assert_eq!(page["hero"]["anilist_banner"], json!(BANNER));
    assert_eq!(asked_of_kitsu(&kitsu).await, listings());
    assert_eq!(asked_of_anilist(&anilist).await, 0);
    assert_eq!(stored_detail(&state), None);
}

/// A show with no cover in its listing, no banner held and no stored
/// detail is read once, as its own page would read it: the page draws
/// the banner AniList has, the detail is stored, and neither the page
/// opened again nor the show's own page asks for anything more.
#[tokio::test]
async fn a_lead_with_no_wide_image_and_no_stored_detail_is_read_once() {
    let td = tempfile::tempdir().expect("td");
    let kitsu = kitsu(&poster(TV), &Value::Null).await;
    serve_detail(&kitsu, "finished").await;
    let anilist = anilist(with_banner()).await;
    let state = Arc::new(state(&td, &kitsu));
    seed_sc(&state);

    let first = page(&state, SC, &anilist).await;
    assert_eq!(first["art"]["id"], TV);
    assert_eq!(first["hero"]["anilist_banner"], json!(BANNER));
    assert_eq!(first["hero"]["cover_image"], banner_as_cover());
    assert_eq!(asked_of_kitsu(&kitsu).await, listings_and_one_read());
    assert_eq!(asked_of_anilist(&anilist).await, 1);
    let stored = stored_detail(&state).expect("the detail is stored");
    assert_eq!(stored["anilist_banner"], json!(BANNER));

    // The page again, then the show's own page: both from what is kept.
    assert_eq!(page(&state, SC, &anilist).await["hero"], first["hero"]);
    let own = crate::commands::kitsu::kitsu_anime_detail_page_with_anilist_base(
        &state,
        TV,
        Some(&anilist.uri()),
    )
    .await
    .expect("the show's page");
    assert_eq!(own.anilist_banner.as_deref(), Some(BANNER));
    assert_eq!(asked_of_kitsu(&kitsu).await, listings_and_one_read());
    assert_eq!(asked_of_anilist(&anilist).await, 1);
}

/// The stored detail lasts as long as the show's page keeps it. Once
/// it has lapsed the page reads it again, once.
#[tokio::test]
async fn a_lead_whose_stored_detail_lapsed_is_read_once_more() {
    let td = tempfile::tempdir().expect("td");
    let kitsu = kitsu(&poster(TV), &Value::Null).await;
    serve_detail(&kitsu, "finished").await;
    let anilist = anilist(with_banner()).await;
    let state = Arc::new(state(&td, &kitsu));
    seed_sc(&state);
    page(&state, SC, &anilist).await;
    // The row as it stands, past its lifetime.
    let key = anime_detail_key(TV);
    let body = meta_cache_get(&state.cache_pool, &key)
        .expect("cache")
        .expect("stored");
    meta_cache_put(&state.cache_pool, &key, &body, 0).expect("lapse");
    assert_eq!(stored_detail(&state), None);

    let again = page(&state, SC, &anilist).await;
    assert_eq!(again["hero"]["anilist_banner"], json!(BANNER));
    let mut asked = listings_and_one_read();
    asked.push("detail".to_string());
    asked.sort();
    // The mappings are kept on their own, longer.
    assert_eq!(asked_of_kitsu(&kitsu).await, asked);
    assert_eq!(asked_of_anilist(&anilist).await, 2);
    assert!(stored_detail(&state).is_some());
}

/// The row is kept for as long as the show's page keeps it: a week for
/// a finished show, a day for any other.
#[tokio::test]
async fn the_read_is_kept_for_the_time_the_show_s_page_keeps_it() {
    for (status, ttl) in [("finished", 7 * 24 * 3600), ("current", 24 * 3600)] {
        let td = tempfile::tempdir().expect("td");
        let kitsu = kitsu(&poster(TV), &Value::Null).await;
        serve_detail(&kitsu, status).await;
        let anilist = anilist(with_banner()).await;
        let state = Arc::new(state(&td, &kitsu));
        seed_sc(&state);
        page(&state, SC, &anilist).await;
        let row = crate::cache::meta_cache_row(&state.cache_pool, &anime_detail_key(TV))
            .expect("cache")
            .expect("stored");
        assert_eq!(row.ttl_seconds, ttl, "{status}");
        assert_eq!(asked_of_kitsu(&kitsu).await, listings_and_one_read());
        assert_eq!(asked_of_anilist(&anilist).await, 1);
    }
}

/// AniList has no banner for the show either: the page draws the
/// poster, the answer is kept with the detail, and the page opened
/// again asks for nothing.
#[tokio::test]
async fn a_lead_anilist_has_no_banner_for_is_not_read_again() {
    let td = tempfile::tempdir().expect("td");
    let kitsu = kitsu(&poster(TV), &Value::Null).await;
    serve_detail(&kitsu, "finished").await;
    let anilist = anilist(with_no_banner()).await;
    let state = Arc::new(state(&td, &kitsu));
    seed_sc(&state);

    for _ in 0..3 {
        let page = page(&state, SC, &anilist).await;
        assert_eq!(page["hero"]["cover_image"], Value::Null);
        assert_eq!(page["hero"].get("anilist_banner"), None);
        assert!(
            page["hero"]["poster_image"].is_object(),
            "the poster is drawn"
        );
    }
    assert_eq!(asked_of_kitsu(&kitsu).await, listings_and_one_read());
    assert_eq!(asked_of_anilist(&anilist).await, 1);
    assert_eq!(
        stored_detail(&state).expect("stored")["cover_image"],
        Value::Null
    );
}

/// AniList refuses this client for a minute: the page answers with the
/// poster and no error, nothing is kept as an absence, and while the
/// refusal lasts the page opened again sends AniList nothing.
#[tokio::test]
async fn anilist_refusing_leaves_the_poster_and_is_not_asked_while_it_refuses() {
    let td = tempfile::tempdir().expect("td");
    let kitsu = kitsu(&poster(TV), &Value::Null).await;
    serve_detail(&kitsu, "finished").await;
    let anilist = anilist(ResponseTemplate::new(429).insert_header("retry-after", "60")).await;
    // One gate for the mock, as AniList's own host has one: the refusal
    // is remembered between the page's reads.
    let _gate = crate::meta::anilist_gate::share_for_tests(
        &anilist.uri(),
        crate::meta::anilist_gate::ANILIST,
    );
    let state = Arc::new(state(&td, &kitsu));
    seed_sc(&state);

    for _ in 0..3 {
        let page = page(&state, SC, &anilist).await;
        assert_eq!(page["hero"]["cover_image"], Value::Null);
        assert_eq!(page["hero"].get("anilist_banner"), None);
        assert!(
            page["hero"]["poster_image"].is_object(),
            "the poster is drawn"
        );
    }
    assert_eq!(asked_of_anilist(&anilist).await, 1);
    assert_eq!(stored_detail(&state), None);
    // Each opening read Kitsu's detail, which is not kept without its
    // banner's answer; the mappings were read once.
    assert_eq!(times_asked(&kitsu, "detail").await, 3);
    assert_eq!(times_asked(&kitsu, "mappings").await, 1);
    // No retry waits for the refusal to end.
    assert_eq!(retries_waiting(&state, &anilist).await, Vec::<u64>::new());
}

/// AniList is down: the page answers with the poster and no error, and
/// nothing is kept as an absence. Each time the page is opened it asks
/// once more, and no retry is queued to ask in between.
#[tokio::test]
async fn anilist_down_leaves_the_poster_and_is_asked_once_per_open() {
    let td = tempfile::tempdir().expect("td");
    let kitsu = kitsu(&poster(TV), &Value::Null).await;
    serve_detail(&kitsu, "finished").await;
    let anilist = anilist(ResponseTemplate::new(503)).await;
    let state = Arc::new(state(&td, &kitsu));
    seed_sc(&state);

    for opened in 1..=2 {
        let page = page(&state, SC, &anilist).await;
        assert_eq!(page["hero"]["cover_image"], Value::Null);
        assert!(
            page["hero"]["poster_image"].is_object(),
            "the poster is drawn"
        );
        assert_eq!(asked_of_anilist(&anilist).await, opened);
        assert_eq!(times_asked(&kitsu, "detail").await, opened);
    }
    assert_eq!(times_asked(&kitsu, "mappings").await, 1);
    assert_eq!(stored_detail(&state), None);
    assert_eq!(retries_waiting(&state, &anilist).await, Vec::<u64>::new());
}

/// The read answers inside the cap: the banner is in the first answer.
/// The cap is the route's own, and the clock stands still for the whole
/// answer, so no time passes on it and the cap cannot have run out
/// before the read ended, however slow the machine.
#[tokio::test]
async fn a_read_inside_the_cap_puts_the_banner_in_the_first_answer() {
    let td = tempfile::tempdir().expect("td");
    let kitsu = kitsu(&poster(TV), &Value::Null).await;
    serve_detail(&kitsu, "finished").await;
    let anilist = anilist(with_banner()).await;
    let state = Arc::new(state(&td, &kitsu));
    seed_sc(&state);

    // A blocking task keeps a paused clock from moving on while the
    // runtime waits on the network (`crate::held::frozen_until`).
    tokio::time::pause();
    let began = tokio::time::Instant::now();
    let (hold_still, still) = std::sync::mpsc::channel::<()>();
    let standing = tokio::task::spawn_blocking(move || still.recv_timeout(CLIENT_TIMEOUT).is_err());
    let page = page_within(&state, SC, &anilist, LEAD_ART_WAIT_CAP).await;
    let took = began.elapsed();
    drop(hold_still);
    standing.await.expect("the clock's hold ends");
    tokio::time::resume();

    assert_eq!(took, Duration::ZERO, "the clock stood still");
    assert_eq!(page["hero"]["anilist_banner"], json!(BANNER));
    assert_eq!(page["hero"]["cover_image"], banner_as_cover());
    assert_eq!(asked_of_anilist(&anilist).await, 1);
    assert_eq!(asked_of_kitsu(&kitsu).await, listings_and_one_read());
}

/// The read is slower than the cap: the answer goes out at the cap
/// with the poster, the read carries on and stores the detail, and the
/// page opened again draws the banner from it, asking for nothing.
#[tokio::test]
async fn a_read_past_the_cap_leaves_the_poster_now_and_the_banner_for_the_next_opening() {
    let td = tempfile::tempdir().expect("td");
    let kitsu = kitsu(&poster(TV), &Value::Null).await;
    serve_detail(&kitsu, "finished").await;
    let (anilist, gate) = anilist_held(with_banner()).await;
    let state = Arc::new(state(&td, &kitsu));
    seed_sc(&state);

    let first = page_at_the_cap(&state, &anilist, &gate).await;
    draws_the_poster(&first);
    assert_eq!(stored_detail(&state), None, "the read is still out");
    assert_eq!(detail_read_out(&state, TV, Some(&anilist.uri())), Some(0));

    // AniList answers at last. Nobody waits for it: the read stores
    // what it found all the same.
    gate.release();
    until("the read stored the detail", || {
        stored_detail(&state).is_some()
    })
    .await;
    let stored = stored_detail(&state).expect("stored");
    assert_eq!(stored["anilist_banner"], json!(BANNER));
    assert_eq!(asked_of_anilist(&anilist).await, 1);
    assert_eq!(asked_of_kitsu(&kitsu).await, listings_and_one_read());

    // The next opening: the banner, and not one request for it.
    let again = page_within(&state, SC, &anilist, LEAD_ART_WAIT_CAP).await;
    assert_eq!(again["hero"]["anilist_banner"], json!(BANNER));
    assert_eq!(again["hero"]["cover_image"], banner_as_cover());
    assert_eq!(asked_of_anilist(&anilist).await, 1);
    assert_eq!(asked_of_kitsu(&kitsu).await, listings_and_one_read());
    assert_eq!(detail_read_out(&state, TV, Some(&anilist.uri())), None);
}

/// The page is opened a second time while the first opening's read is
/// still out: the second joins that read. Kitsu is asked for the
/// detail and the mappings once and AniList once, for both.
#[tokio::test]
async fn a_second_opening_while_the_read_is_out_joins_it() {
    let td = tempfile::tempdir().expect("td");
    let kitsu = kitsu(&poster(TV), &Value::Null).await;
    serve_detail(&kitsu, "finished").await;
    let (anilist, gate) = anilist_held(with_banner()).await;
    let state = Arc::new(state(&td, &kitsu));
    seed_sc(&state);
    let uri = anilist.uri();

    let first = page_at_the_cap(&state, &anilist, &gate).await;
    draws_the_poster(&first);

    // The second opening does not wait at all, so its answer is the
    // poster too; its read is left behind it, waiting on the first's.
    let second = page_within(&state, SC, &anilist, Duration::ZERO).await;
    draws_the_poster(&second);
    until("the second opening's read joined the first's", || {
        detail_read_out(&state, TV, Some(&uri)) == Some(1)
    })
    .await;

    gate.release();
    until("the one read ended", || {
        detail_read_out(&state, TV, Some(&uri)).is_none()
    })
    .await;
    assert_eq!(asked_of_anilist(&anilist).await, 1);
    assert_eq!(asked_of_kitsu(&kitsu).await, listings_and_one_read());
    assert_eq!(times_asked(&kitsu, "detail").await, 1);
    assert_eq!(times_asked(&kitsu, "mappings").await, 1);

    let third = page_within(&state, SC, &anilist, LEAD_ART_WAIT_CAP).await;
    assert_eq!(third["hero"]["cover_image"], banner_as_cover());
    assert_eq!(asked_of_anilist(&anilist).await, 1);
}

/// AniList never answers: the page answers at the cap with the poster,
/// and the one read ends when the metadata client's own timeout ends
/// its request, having stored nothing and queued nothing. The client is
/// the one the app builds, and the clock a paused one, so the timeout
/// that ends the read is production's, at its own length.
#[tokio::test]
async fn a_read_that_never_answers_leaves_the_poster_and_ends_at_the_client_s_timeout() {
    let td = tempfile::tempdir().expect("td");
    let kitsu = kitsu(&poster(TV), &Value::Null).await;
    serve_detail(&kitsu, "finished").await;
    let (anilist, gate) = anilist_held(with_banner()).await;
    let mut state = state(&td, &kitsu);
    state.meta_http = crate::proxy::upstream::build_meta_client();
    let state = Arc::new(state);
    seed_sc(&state);
    let uri = anilist.uri();

    let began = tokio::time::Instant::now();
    let page = page_at_the_cap(&state, &anilist, &gate).await;
    draws_the_poster(&page);
    assert_eq!(detail_read_out(&state, TV, Some(&uri)), Some(0));

    // Only timers move the clock from here, and the lookup is held:
    // the read can end by the client's timeout alone.
    tokio::time::pause();
    while detail_read_out(&state, TV, Some(&uri)).is_some() {
        assert!(
            began.elapsed() <= CLIENT_TIMEOUT + Duration::from_secs(1),
            "the read outlived the client's timeout: {:?}",
            began.elapsed()
        );
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    let ended_after = began.elapsed();
    tokio::time::resume();
    assert!(
        ended_after > LEAD_ART_WAIT_CAP,
        "the read ran on past the cap: {ended_after:?}"
    );

    gate.release();
    assert_eq!(asked_of_anilist(&anilist).await, 1);
    assert_eq!(asked_of_kitsu(&kitsu).await, listings_and_one_read());
    assert_eq!(stored_detail(&state), None);
    assert_eq!(retries_waiting(&state, &anilist).await, Vec::<u64>::new());
}

/// A Continue strip's warm already asked AniList for the show and was
/// told it has no banner: the read takes that answer, asks AniList
/// nothing, and keeps the detail, so the page opened again asks for
/// nothing.
#[tokio::test]
async fn a_lead_a_warm_found_no_banner_for_asks_anilist_nothing() {
    let td = tempfile::tempdir().expect("td");
    let kitsu = kitsu(&poster(TV), &Value::Null).await;
    serve_detail(&kitsu, "finished").await;
    let anilist = anilist(with_banner()).await;
    let state = Arc::new(state(&td, &kitsu));
    seed_sc(&state);
    crate::commands::anilist_banner_memo::remember_warmed(&state.cache_pool, TV, None);

    for _ in 0..2 {
        let page = page(&state, SC, &anilist).await;
        assert_eq!(page["hero"]["cover_image"], Value::Null);
        assert!(
            page["hero"]["poster_image"].is_object(),
            "the poster is drawn"
        );
    }
    let mut asked = listings();
    asked.push("detail".to_string());
    asked.sort();
    assert_eq!(asked_of_kitsu(&kitsu).await, asked);
    assert_eq!(asked_of_anilist(&anilist).await, 0);
    assert!(stored_detail(&state).is_some());
}

/// Through the route: a show whose mappings name no id AniList could be
/// asked by is read from Kitsu alone, and the page answers 200 with its
/// poster.
#[tokio::test]
async fn the_route_reads_a_lead_kitsu_maps_to_nothing_from_kitsu_alone() {
    let td = tempfile::tempdir().expect("td");
    let kitsu = kitsu(&poster(TV), &Value::Null).await;
    serve_mappings(&kitsu, None).await;
    serve_detail_alone(&kitsu, "finished").await;
    let state = state(&td, &kitsu);
    seed_sc(&state);
    let pool = state.cache_pool.clone();

    let page = routed(state, SC).await;
    assert_eq!(page["hero"]["cover_image"], Value::Null);
    assert!(
        page["hero"]["poster_image"].is_object(),
        "the poster is drawn"
    );
    // The route waits for the read no longer than its cap, so the read
    // is awaited here rather than taken to have ended with the answer.
    until("the read stored the detail", || {
        meta_cache_get(&pool, &anime_detail_key(TV))
            .expect("cache")
            .is_some()
    })
    .await;
    assert_eq!(asked_of_kitsu(&kitsu).await, listings_and_one_read());
}

/// Through the route: Kitsu cannot serve the show's detail, and the
/// page still answers 200, with what the listing held.
#[tokio::test]
async fn the_route_answers_with_the_poster_when_the_read_fails() {
    let td = tempfile::tempdir().expect("td");
    let kitsu = kitsu(&poster(TV), &Value::Null).await;
    Mock::given(method("GET"))
        .and(path(format!("/anime/{TV}")))
        .respond_with(ResponseTemplate::new(500))
        .mount(&kitsu)
        .await;
    let state = state(&td, &kitsu);
    seed_sc(&state);

    let page = routed(state, SC).await;
    assert_eq!(
        page["hero"],
        json!({ "cover_image": null, "poster_image": poster(TV) })
    );
    // The route waits for the read no longer than its cap: the request
    // is awaited here rather than taken to have left with the answer.
    let deadline = std::time::Instant::now() + CLIENT_TIMEOUT;
    while times_asked(&kitsu, "detail").await == 0 {
        assert!(
            std::time::Instant::now() < deadline,
            "the detail is asked for"
        );
        tokio::task::yield_now().await;
    }
    assert_eq!(times_asked(&kitsu, "detail").await, 1);
}

/// Kitsu answers that the show's entry is gone: the page answers with
/// what the listing held, and no error. The answer is recorded as any
/// detail read a viewer's action makes records it (`kitsu_gone`), and
/// no detail is kept, so each opening asks Kitsu once and AniList
/// nothing.
#[tokio::test]
async fn kitsu_answering_the_show_is_gone_leaves_the_poster_and_marks_it() {
    let td = tempfile::tempdir().expect("td");
    let kitsu = kitsu(&poster(TV), &Value::Null).await;
    Mock::given(method("GET"))
        .and(path(format!("/anime/{TV}")))
        .respond_with(ResponseTemplate::new(404))
        .mount(&kitsu)
        .await;
    let anilist = anilist(with_banner()).await;
    let state = Arc::new(state(&td, &kitsu));
    seed_sc(&state);

    for opened in 1..=2 {
        let page = page(&state, SC, &anilist).await;
        assert_eq!(
            page["hero"],
            json!({ "cover_image": null, "poster_image": poster(TV) })
        );
        assert_eq!(times_asked(&kitsu, "detail").await, opened);
    }
    assert_eq!(times_asked(&kitsu, "mappings").await, 0);
    assert_eq!(asked_of_anilist(&anilist).await, 0);
    assert_eq!(stored_detail(&state), None);
    assert!(crate::commands::kitsu_gone::is_gone(&state, TV).expect("cache"));
}

/// Kitsu cannot serve the show's detail: the page answers with what
/// the listing held, and no error.
#[tokio::test]
async fn kitsu_failing_the_detail_leaves_the_poster() {
    let td = tempfile::tempdir().expect("td");
    let kitsu = kitsu(&poster(TV), &Value::Null).await;
    Mock::given(method("GET"))
        .and(path(format!("/anime/{TV}")))
        .respond_with(ResponseTemplate::new(500))
        .mount(&kitsu)
        .await;
    let anilist = anilist(with_banner()).await;
    let state = Arc::new(state(&td, &kitsu));
    seed_sc(&state);

    let page = page(&state, SC, &anilist).await;
    assert_eq!(
        page["hero"],
        json!({ "cover_image": null, "poster_image": poster(TV) })
    );
    assert_eq!(asked_of_anilist(&anilist).await, 0);
}

/// A franchise read in part still names its page for a show, and that
/// show is read the same way.
#[tokio::test]
async fn a_franchise_read_in_part_reads_its_lead_the_same_way() {
    let td = tempfile::tempdir().expect("td");
    let kitsu = MockServer::start().await;
    Mock::given(method("GET"))
        .and(path(format!("/anime/{SC}/media-relationships")))
        .respond_with(ResponseTemplate::new(200).set_body_json(listing(
            "prequel",
            TV,
            "2012-10-06",
            &poster(TV),
            &Value::Null,
        )))
        .mount(&kitsu)
        .await;
    // The 2012 series' own relations come back short of their count.
    let short = json!({ "data": [], "included": [], "meta": { "count": 1 } });
    Mock::given(method("GET"))
        .and(path(format!("/anime/{TV}/media-relationships")))
        .respond_with(ResponseTemplate::new(200).set_body_json(short))
        .mount(&kitsu)
        .await;
    serve_detail(&kitsu, "finished").await;
    let anilist = anilist(with_banner()).await;
    let state = Arc::new(state(&td, &kitsu));
    seed_sc(&state);

    let page = page(&state, SC, &anilist).await;
    assert_eq!(page["total"], Value::Null, "read in part");
    assert_eq!(page["art"]["id"], TV);
    assert_eq!(page["hero"]["anilist_banner"], json!(BANNER));
    assert_eq!(asked_of_anilist(&anilist).await, 1);
    let asked = asked_of_kitsu(&kitsu).await;
    assert_eq!(asked.iter().filter(|a| *a == "detail").count(), 1);
    assert_eq!(asked.iter().filter(|a| *a == "mappings").count(), 1);
}
