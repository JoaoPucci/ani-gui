//! A show page answered ahead of the source with a list of its own,
//! whose reading then fails and takes that source down.
//!
//! The page reads once more only when the reading's ticket lands
//! (`frontend/src/lib/refill/refill.ts`). A source that went down is
//! asked nothing on the page's next read, which is served what it
//! remembers, a recap among it: a different answer from the one the
//! page holds, though the source kept nothing new. So the reading
//! lands, and the page's read once more asks no site.
//!
//! A read the answer waits for, when nothing plays yet or no ticket
//! can be had, carries no ticket, so the page is never told to read
//! again. When it takes the source down, the answer it waited for is
//! already the one a page read while the source is down is given.

use std::sync::Arc;

use serde_json::{json, Value};

use super::by_number_tests::seated_with;
use super::tests::{answered, kitsu, send, ASKED};
use crate::api::refill::REFILL_HEADER;
use crate::api::test_router;
use crate::app::AppState;
use crate::scraper::table_provider::TableProvider;
use crate::sources::health::{self, Failure, Health, Outcome};
use crate::sources::registry::memory::testing::page_on;
use crate::sources::{registry, Addressing, SourceId};

/// The source with a list of its own.
fn listing() -> SourceId {
    registry::descriptors()
        .find(|d| d.addressing == Addressing::ByOwnListing)
        .expect("a source with a list of its own")
        .id
}

/// The listing source's memory of show 1: its two episodes, a recap
/// 2.5 after them, and a server row for the recap on the first site
/// asked by number.
fn remember_a_recap(state: &AppState) {
    let label = listing().label();
    let copy = format!("{label}:show-1-7");
    let listed = json!({
        "copies": [{
            "label": null,
            "key": copy,
            "title": "Show 1",
            "listed": [[1, "1"], [2, "2"], [3, "2.5"]],
            "offset": 0,
            "unread_past": null,
            "extras": [{ "label": "2.5", "slot": 3, "appended": true }],
            "ids": []
        }],
        "alignment": "Plain"
    });
    let rows = json!({
        "slot": 3,
        "rows": [{ "mode": "sub", "name": "HD-1", "embed_url": page_on(0, "stream/s-2/1003/sub") }]
    });
    let families = (
        crate::cache::families::SOURCE_MEMORY,
        crate::cache::families::SOURCE_MEMORY_ROWS,
    );
    for (key, body) in [
        (format!("{}{label}:1", families.0), listed),
        (format!("{}{label}:1|{copy}|2.5", families.1), rows),
    ] {
        crate::cache::meta_cache_put(&state.cache_pool, &key, &body.to_string(), u64::MAX)
            .expect("the memory is kept");
    }
}

/// The page's check: the answer and the tickets it carries.
async fn checked(app: &axum::Router) -> (Value, Vec<u64>) {
    let response = send(app, "/api/availability", ASKED).await;
    let tickets = response
        .headers()
        .get(REFILL_HEADER)
        .and_then(|v| v.to_str().ok())
        .map(|joined| {
            joined
                .split(',')
                .map(|t| t.parse().expect("a ticket"))
                .collect()
        })
        .unwrap_or_default();
    let body = http_body_util::BodyExt::collect(response.into_body())
        .await
        .expect("the body")
        .to_bytes();
    (
        serde_json::from_slice(&body).expect("a JSON answer"),
        tickets,
    )
}

#[tokio::test]
async fn a_reading_that_takes_its_source_down_lands_and_the_page_reads_what_it_remembers() {
    let kitsu = kitsu().await;
    let (state, [first, second], table) =
        seated_with(&kitsu, true, &[], &[1, 2], TableProvider::unreachable());
    remember_a_recap(&state);
    let app = test_router(Arc::clone(&state));

    // The sites asked by number play both episodes: the page is
    // answered at once, the listing's site still read behind it.
    let (ahead, tickets) = checked(&app).await;
    assert_eq!(ahead["episode_count"], 2);
    assert_eq!(ahead["pending"], true);
    assert_eq!(ahead["extra_episodes"], json!([]));
    assert_eq!(tickets.len(), 1, "the answer carries the reading's ticket");

    // Its site's connection is cut: the reading fails, and the source
    // is down. The page is told the reading landed.
    let waited = json!({ "tickets": tickets }).to_string();
    let ended = answered(&app, "/api/refills/wait", &waited).await;
    assert!(
        matches!(
            health::kept(&state.cache_pool, listing()),
            Health::Down { .. }
        ),
        "{:?}",
        health::kept(&state.cache_pool, listing())
    );
    assert_eq!(ended, json!([{ "ticket": tickets[0], "landed": true }]));

    // The page reads once more: served what the source remembers, the
    // recap, with nothing left to wait for, and no site asked.
    let asked = (first.asked(), second.asked(), table.asked().len());
    let (again, none) = checked(&app).await;
    assert_eq!(again["episode_count"], 2);
    assert_eq!(again["extra_episodes"], json!(["2.5"]));
    assert_eq!(again["pending"], false);
    assert_eq!(none, Vec::<u64>::new());
    assert_eq!(
        (first.asked(), second.asked(), table.asked().len()),
        asked,
        "the read once more asked a site"
    );
}

#[tokio::test]
async fn a_reading_that_fails_a_trial_lands_as_one_that_took_its_source_down() {
    let kitsu = kitsu().await;
    let (state, [first, second], table) =
        seated_with(&kitsu, true, &[], &[1, 2], TableProvider::unreachable());
    remember_a_recap(&state);
    // Down long ago, and due a trial: the page's check is it.
    health::record(
        &state.cache_pool,
        listing(),
        Outcome::Failed(Failure::AtOnce),
        0,
    );
    let app = test_router(Arc::clone(&state));

    let (ahead, tickets) = checked(&app).await;
    assert_eq!(ahead["pending"], true);
    let waited = json!({ "tickets": tickets }).to_string();
    let ended = answered(&app, "/api/refills/wait", &waited).await;
    assert_eq!(ended, json!([{ "ticket": tickets[0], "landed": true }]));

    let asked = (first.asked(), second.asked(), table.asked().len());
    let (again, _) = checked(&app).await;
    assert_eq!(again["extra_episodes"], json!(["2.5"]));
    assert_eq!(again["pending"], false);
    assert_eq!(
        (first.asked(), second.asked(), table.asked().len()),
        asked,
        "the read once more asked a site"
    );
}

#[tokio::test]
async fn a_reading_that_fails_and_leaves_its_source_up_ends_unlanded() {
    let kitsu = kitsu().await;
    // A server error may pass: one leaves the source up, and the
    // page's next read would read its site again, so the page is told
    // nothing landed and reads nothing more.
    let (state, _, _) = seated_with(&kitsu, true, &[], &[1, 2], TableProvider::refusing(500));
    remember_a_recap(&state);
    let app = test_router(Arc::clone(&state));

    let (ahead, tickets) = checked(&app).await;
    assert_eq!(ahead["pending"], true);
    let waited = json!({ "tickets": tickets }).to_string();
    let ended = answered(&app, "/api/refills/wait", &waited).await;
    assert!(
        matches!(
            health::kept(&state.cache_pool, listing()),
            Health::Up { misses: 1, .. }
        ),
        "{:?}",
        health::kept(&state.cache_pool, listing())
    );
    assert_eq!(ended, json!([{ "ticket": tickets[0], "landed": false }]));
}

#[tokio::test]
async fn a_reading_whose_source_another_request_put_down_meanwhile_lands() {
    let kitsu = kitsu().await;
    // The reading's own failure is a server error, which alone leaves
    // the source up. Held on its site, it is overtaken by a play that
    // puts the source down, and fails while the source rests: the
    // same outage, which changes nothing. The source cannot be asked,
    // so the page's next read is a different answer, and it lands.
    let (hold, gate) = crate::held::gate();
    let (state, [first, second], table) = seated_with(
        &kitsu,
        true,
        &[],
        &[1, 2],
        TableProvider::refusing(500).holding(hold),
    );
    remember_a_recap(&state);
    let app = test_router(Arc::clone(&state));

    let (ahead, tickets) = checked(&app).await;
    assert_eq!(ahead["pending"], true);
    assert_eq!(tickets.len(), 1, "the answer carries the reading's ticket");
    gate.asked().await;
    health::record(
        &state.cache_pool,
        listing(),
        Outcome::Failed(Failure::AtOnce),
        crate::sources::facts::now(),
    );
    let down = health::kept(&state.cache_pool, listing());
    assert!(matches!(down, Health::Down { .. }), "{down:?}");
    gate.release();

    let waited = json!({ "tickets": tickets }).to_string();
    let ended = answered(&app, "/api/refills/wait", &waited).await;
    assert_eq!(
        health::kept(&state.cache_pool, listing()),
        down,
        "a failure while the source rests changed its health"
    );
    assert_eq!(ended, json!([{ "ticket": tickets[0], "landed": true }]));

    let asked = (first.asked(), second.asked(), table.asked().len());
    let (again, _) = checked(&app).await;
    assert_eq!(again["extra_episodes"], json!(["2.5"]));
    assert_eq!(again["pending"], false);
    assert_eq!(
        (first.asked(), second.asked(), table.asked().len()),
        asked,
        "the read once more asked a site"
    );
}

/// The page's check, and that it carried no ticket: answered with
/// nothing left to wait for.
async fn answered_whole(app: &axum::Router) -> Value {
    let (answer, tickets) = checked(app).await;
    assert_eq!(tickets, Vec::<u64>::new(), "the answer carries a ticket");
    assert_eq!(answer["pending"], false);
    answer
}

#[tokio::test]
async fn a_waited_for_read_that_takes_its_source_down_offers_what_it_remembers() {
    let kitsu = kitsu().await;
    // The sites asked by number hold nothing of the show: nothing
    // plays yet, so the listing's site is asked and waited for, and
    // the page is told of no reading to wait on.
    let (state, [first, second], table) =
        seated_with(&kitsu, true, &[], &[], TableProvider::unreachable());
    remember_a_recap(&state);
    let app = test_router(Arc::clone(&state));

    // Its connection is cut: the read puts the source down, and the
    // answer is the one a page read while it is down is given, the
    // recap it remembers offered.
    let answer = answered_whole(&app).await;
    assert!(
        matches!(
            health::kept(&state.cache_pool, listing()),
            Health::Down { .. }
        ),
        "{:?}",
        health::kept(&state.cache_pool, listing())
    );
    assert_eq!(answer["extra_episodes"], json!(["2.5"]));

    // The next read is answered the same, asking no site.
    let asked = (first.asked(), second.asked(), table.asked().len());
    let again = answered_whole(&app).await;
    assert_eq!(again["extra_episodes"], answer["extra_episodes"]);
    assert_eq!(again["withheld"], answer["withheld"]);
    assert_eq!(
        (first.asked(), second.asked(), table.asked().len()),
        asked,
        "the next read asked a site"
    );
}

#[tokio::test]
async fn a_read_waited_for_with_no_ticket_to_be_had_that_takes_its_source_down_offers_what_it_remembers(
) {
    let kitsu = kitsu().await;
    let (state, _, _) = seated_with(&kitsu, true, &[], &[1, 2], TableProvider::unreachable());
    remember_a_recap(&state);
    let app = test_router(Arc::clone(&state));

    // As many tickets are out as there can be: the reading is waited
    // for, and its failure puts the source down.
    let full = crate::commands::held_fill::work::none_to_be_had();
    let answer = answered_whole(&app).await;
    drop(full);
    assert!(
        matches!(
            health::kept(&state.cache_pool, listing()),
            Health::Down { .. }
        ),
        "{:?}",
        health::kept(&state.cache_pool, listing())
    );
    assert_eq!(answer["episode_count"], 2);
    assert_eq!(answer["extra_episodes"], json!(["2.5"]));
}
