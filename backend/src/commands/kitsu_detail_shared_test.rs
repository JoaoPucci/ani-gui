//! Two reads of one anime's detail at the same time share one request.
//!
//! On a first visit the show page reads the detail, and the franchise
//! walk reads the same detail for the entry it was asked about. Before
//! either answer was cached, each sent Kitsu its own request: the
//! listing reads were shared in flight (`franchise::franchise_listing`)
//! and the detail reads were not.

use wiremock::matchers::{method, path};
use wiremock::{Mock, MockServer, ResponseTemplate};

use super::tests::state_with_kitsu_at;
use super::*;
use crate::meta::kitsu::KitsuClient;

const DETAIL: &[u8] = include_bytes!("../../../tests/fixtures/kitsu/anime_one_piece_detail.json");

/// Kitsu answering `/anime/12` slowly, so two reads overlap, and
/// expecting one request.
async fn slow_detail(answer: ResponseTemplate) -> MockServer {
    let server = MockServer::start().await;
    Mock::given(method("GET"))
        .and(path("/anime/12"))
        .respond_with(answer.set_delay(std::time::Duration::from_millis(200)))
        .expect(1)
        .mount(&server)
        .await;
    server
}

#[tokio::test]
async fn the_show_page_and_the_walk_reading_one_detail_at_once_make_one_request() {
    let server = slow_detail(
        ResponseTemplate::new(200)
            .insert_header("content-type", "application/vnd.api+json")
            .set_body_bytes(DETAIL.to_vec()),
    )
    .await;
    let state = state_with_kitsu_at(&server.uri());
    let (page, walk) = tokio::join!(
        kitsu_anime_detail_page(&state, "12"),
        kitsu_anime_detail(&state, "12")
    );
    let (page, walk) = (page.expect("page read"), walk.expect("walk read"));
    assert_eq!(page.id, "12");
    assert_eq!(page.canonical_title, walk.canonical_title);
    server.verify().await;
}

/// A failure is shared as well: the second read does not ask again
/// while the first is still waiting on the same answer.
#[tokio::test]
async fn a_failed_read_is_shared_with_the_read_waiting_on_it() {
    let server = slow_detail(ResponseTemplate::new(503)).await;
    let state = state_with_kitsu_at(&server.uri());
    let (a, b) = tokio::join!(
        kitsu_anime_detail(&state, "12"),
        kitsu_anime_detail(&state, "12")
    );
    assert!(a.is_err() && b.is_err(), "both reads report the failure");
    server.verify().await;
}

/// Reads of two different details are not held to one request.
#[tokio::test]
async fn reads_of_two_details_each_ask_kitsu() {
    let server = MockServer::start().await;
    for id in ["12", "13"] {
        Mock::given(method("GET"))
            .and(path(format!("/anime/{id}")))
            .respond_with(
                ResponseTemplate::new(200)
                    .insert_header("content-type", "application/vnd.api+json")
                    .set_body_bytes(
                        String::from_utf8_lossy(DETAIL)
                            .replace("\"12\"", &format!("\"{id}\""))
                            .into_bytes(),
                    ),
            )
            .expect(1)
            .mount(&server)
            .await;
    }
    let state = state_with_kitsu_at(&server.uri());
    let (a, b) = tokio::join!(
        kitsu_anime_detail(&state, "12"),
        kitsu_anime_detail(&state, "13")
    );
    assert_eq!(a.expect("12").id, "12");
    assert_eq!(b.expect("13").id, "13");
    server.verify().await;
}

/// `server` answering `/anime/12` with the detail, the answer held at
/// `hold` until the test lets it go. The test declares the gate after
/// the server, so that the gate goes first however the test ends.
async fn held_detail(server: &MockServer, hold: crate::held::Hold) {
    Mock::given(method("GET"))
        .and(path("/anime/12"))
        .respond_with(crate::held::Held::new(
            hold,
            ResponseTemplate::new(200)
                .insert_header("content-type", "application/vnd.api+json")
                .set_body_bytes(DETAIL.to_vec()),
        ))
        .mount(server)
        .await;
}

/// How many times `server` was asked for `/anime/12`.
async fn detail_requests(server: &MockServer) -> usize {
    server
        .received_requests()
        .await
        .expect("requests recorded")
        .iter()
        .filter(|request| request.url.path() == "/anime/12")
        .count()
}

/// Two app states reading one detail at once each ask their own Kitsu,
/// and neither waits for the other: a read in flight is shared within
/// a state, never across two, which each keep their own cache. The
/// backend runs one state, but the test binary's states each keep
/// their own, and nearly all of them read the same few shows.
#[tokio::test]
async fn two_states_reading_one_detail_at_once_do_not_wait_on_each_other() {
    let held_kitsu = MockServer::start().await;
    let free_kitsu = MockServer::start().await;
    let (hold, gate) = crate::held::gate();
    held_detail(&held_kitsu, hold).await;
    Mock::given(method("GET"))
        .and(path("/anime/12"))
        .respond_with(
            ResponseTemplate::new(200)
                .insert_header("content-type", "application/vnd.api+json")
                .set_body_bytes(DETAIL.to_vec()),
        )
        .expect(1)
        .mount(&free_kitsu)
        .await;
    let held = state_with_kitsu_at(&held_kitsu.uri());
    let free = state_with_kitsu_at(&free_kitsu.uri());

    let first = kitsu_anime_detail(&held, "12");
    let second = async {
        // The first state's read is out, and held at its Kitsu.
        gate.asked().await;
        let read = kitsu_anime_detail(&free, "12");
        tokio::pin!(read);
        // Given as long as the held helpers give a waiter to come, and
        // then let go, so a read that waits ends the test rather than
        // hanging it.
        let read = tokio::select! {
            detail = &mut read => Some(detail),
            () = tokio::time::sleep(std::time::Duration::from_secs(30)) => None,
        };
        gate.release();
        read
    };
    let (first, second) = tokio::join!(first, second);

    let second = second.expect("the second state's read waited for the first state's");
    assert_eq!(second.expect("second read").id, "12");
    assert_eq!(first.expect("first read").id, "12");
    assert_eq!(detail_requests(&held_kitsu).await, 1);
    free_kitsu.verify().await;
}

/// A copy of the app state and the state it was copied from read one
/// detail at once, and Kitsu is asked once. A held-back banner's retry
/// runs on such a copy: it shares the state's cache and its Kitsu, so
/// a second request would ask Kitsu what the first is already fetching
/// into the cache both read.
#[tokio::test]
async fn a_copy_of_the_state_joins_its_originals_read_of_a_detail() {
    let kitsu = MockServer::start().await;
    let (hold, gate) = crate::held::gate();
    held_detail(&kitsu, hold).await;
    let state = state_with_kitsu_at(&kitsu.uri());
    let copy: AppState = AppState::clone(&state);

    let first = kitsu_anime_detail(&state, "12");
    let second = async {
        // The original's read is out, and held at Kitsu.
        gate.asked().await;
        // Run as the retry runs it, at a retry's rank.
        let read = crate::meta::anilist_gate::as_retry(kitsu_anime_detail(&copy, "12"));
        tokio::pin!(read);
        // The copy's read joins the original's, or, after as long as
        // the held helpers give a waiter to come (30 s), the gate is let
        // go and whatever the copy sent Kitsu is counted below. Not
        // read off the server, which the held request keeps from
        // answering until the gate is let go, and not `held::until`,
        // whose panic would end the test before the count says what
        // went wrong.
        let came = async {
            let deadline = tokio::time::Instant::now() + std::time::Duration::from_secs(30);
            while detail_read_out(&state, "12", None) != Some(1)
                && tokio::time::Instant::now() < deadline
            {
                tokio::time::sleep(std::time::Duration::from_millis(2)).await;
            }
        };
        tokio::select! {
            detail = &mut read => {
                gate.release();
                return detail;
            }
            () = came => {}
        }
        gate.release();
        read.await
    };
    let (first, second) = tokio::join!(first, second);

    assert_eq!(first.expect("the original's read").id, "12");
    assert_eq!(second.expect("the copy's read").id, "12");
    assert_eq!(
        detail_requests(&kitsu).await,
        1,
        "the copy asked Kitsu again for what its original was fetching"
    );
}

/// A page's read of a detail that a held-back fill's retry is already
/// reading runs on its own rather than wait for the retry's. The
/// retry's banner request goes at a retry's rank, which ranks behind
/// every page and background request and is refused where a page's is
/// sent; a
/// page handed that refusal would be served without its banner, and
/// with no retry ticket to wait on. The retry's copy reads a Kitsu of
/// its own here, held, so a page that waits on the retry's read is
/// seen to wait while one that runs its own is answered by the other.
#[tokio::test]
async fn a_page_does_not_wait_on_a_read_a_retry_leads() {
    let retry_kitsu = MockServer::start().await;
    let page_kitsu = MockServer::start().await;
    Mock::given(method("GET"))
        .and(path("/anime/12"))
        .respond_with(
            ResponseTemplate::new(200)
                .insert_header("content-type", "application/vnd.api+json")
                .set_body_bytes(DETAIL.to_vec()),
        )
        .expect(1)
        .mount(&page_kitsu)
        .await;
    let (hold, gate) = crate::held::gate();
    held_detail(&retry_kitsu, hold).await;
    let state = state_with_kitsu_at(&page_kitsu.uri());
    let mut copy: AppState = AppState::clone(&state);
    copy.kitsu = KitsuClient::with_base(reqwest::Client::new(), retry_kitsu.uri());

    let retry = crate::meta::anilist_gate::as_retry(kitsu_anime_detail(&copy, "12"));
    let page = async {
        // The retry's read is out, and held at its Kitsu.
        gate.asked().await;
        let read = kitsu_anime_detail(&state, "12");
        tokio::pin!(read);
        // Given as long as the held helpers give a waiter to come, and
        // then let go, so a read that waits ends the test rather than
        // hanging it.
        let read = tokio::select! {
            detail = &mut read => Some(detail),
            () = tokio::time::sleep(std::time::Duration::from_secs(30)) => None,
        };
        gate.release();
        read
    };
    let (retry, page) = tokio::join!(retry, page);

    let page = page.expect("the page's read waited on the read the retry leads");
    assert_eq!(page.expect("the page's read").id, "12");
    assert_eq!(retry.expect("the retry's read").id, "12");
    page_kitsu.verify().await;
}
