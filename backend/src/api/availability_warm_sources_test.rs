//! The warm of a list's cards with the switch on, as the source with a
//! list of its own is asked in it: only as its standing lets a card's
//! check ask it. The warm runs in the background, so its site failing
//! rests nothing; a viewer's check that takes over its walk records
//! what the walk came to, once, as any survey's is.

use std::sync::Arc;

use serde_json::json;

use super::by_number_tests::{seated_with, warmed};
use super::tests::{answered, kitsu, with, ASKED};
use crate::api::test_router;
use crate::app::AppState;
use crate::scraper::table_provider::TableProvider;
use crate::sources::health::{self, Failure, Health, Outcome};
use crate::sources::{registry, Addressing, SourceId};

/// The source with a list of its own.
fn listing() -> SourceId {
    registry::descriptors()
        .find(|d| d.addressing == Addressing::ByOwnListing)
        .expect("a source with a list of its own")
        .id
}

fn kept(state: &AppState) -> Health {
    health::kept(&state.cache_pool, listing())
}

#[tokio::test]
async fn a_warm_the_sources_asked_by_number_say_no_to_asks_the_listing_and_rests_it_for_nothing() {
    let kitsu = kitsu().await;
    let (state, [first, second], table) =
        seated_with(&kitsu, true, &[], &[], TableProvider::unreachable());
    crate::commands::availability::warm(Arc::clone(&state), warmed()).await;
    assert!(!first.asked().is_empty() && !second.asked().is_empty());
    assert!(
        !table.asked().is_empty(),
        "the listing's site was never asked"
    );
    assert_eq!(kept(&state), Health::default());
}

#[tokio::test]
async fn a_warm_asks_a_listing_that_is_down_nothing_and_runs_it_no_trial() {
    let kitsu = kitsu().await;
    let now = crate::sources::facts::now();
    // Down a moment ago, and down long enough ago to be due a trial: a
    // card's check runs none, so neither is asked.
    for at in [now, 0] {
        let (state, [first, second], table) =
            seated_with(&kitsu, true, &[], &[], TableProvider::unreachable());
        health::record(
            &state.cache_pool,
            listing(),
            Outcome::Failed(Failure::AtOnce),
            at,
        );
        let before = kept(&state);
        crate::commands::availability::warm(Arc::clone(&state), warmed()).await;
        // The sources asked by number said no first: the listing was
        // reached, and asked nothing.
        assert!(!first.asked().is_empty() && !second.asked().is_empty());
        assert_eq!(table.asked(), [], "down since {at}");
        assert_eq!(kept(&state), before, "down since {at}");
    }
}

/// A warm and a second check of the same show waiting on one walk of
/// the listing's site, the walk answering a 5xx: what it came to is
/// `recorded`. `second` is the check's question: a card's joins the
/// warm's background walk, and a viewer's takes it over.
async fn one_walk_recorded_once(second: &str, recorded: fn(Health) -> bool) {
    let kitsu = kitsu().await;
    let (hold, gate) = crate::held::gate();
    let (state, _, table) = seated_with(
        &kitsu,
        true,
        &[],
        &[],
        TableProvider::refusing(500).holding(hold),
    );
    let warming = {
        let state = Arc::clone(&state);
        tokio::spawn(async move { crate::commands::availability::warm(state, warmed()).await })
    };
    gate.asked().await;
    let app = test_router(Arc::clone(&state));
    let flights = state.availability_refreshes.flights.clone();
    let row = crate::commands::availability::cache_key("1", "sub");
    let releasing = async {
        crate::held::until("the check waits on the warm's walk", || {
            flights.waiting(&row) == Some(2)
        })
        .await;
        gate.release();
    };
    tokio::join!(answered(&app, "/api/availability", second), releasing);
    warming.await.expect("the warm ends");
    assert!(!table.asked().is_empty());
    assert!(recorded(kept(&state)), "{:?}", kept(&state));
}

#[tokio::test]
async fn a_warm_and_a_cards_check_joining_its_walk_rest_nothing() {
    one_walk_recorded_once(&with(&json!({ "background": true })), |h| {
        h == Health::default()
    })
    .await;
}

#[tokio::test]
async fn a_warm_and_a_viewers_check_taking_over_its_walk_record_it_once() {
    one_walk_recorded_once(ASKED, |h| matches!(h, Health::Up { misses: 1, .. })).await;
}

#[tokio::test]
async fn with_the_switch_off_the_warm_asks_the_listing_the_released_way_and_records_nothing() {
    let kitsu = kitsu().await;
    let (state, [first, second], table) =
        seated_with(&kitsu, false, &[], &[], TableProvider::unreachable());
    crate::commands::availability::warm(Arc::clone(&state), warmed()).await;
    assert!(first.asked().is_empty() && second.asked().is_empty());
    assert!(
        !table.asked().is_empty(),
        "the released warm asked its site"
    );
    assert_eq!(kept(&state), Health::default());
}
