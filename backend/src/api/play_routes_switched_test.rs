//! What decides which site plays, through the routes: a Settings save
//! switching a source off, and a launch whose flags are never decided,
//! which runs the released way once the store's limit is past.

use std::sync::Arc;
use std::time::Duration;

use axum::http::StatusCode;
use serde_json::{json, Value};

use super::{by_number, kitsu, query_of, seated, send, told, with, Holding, MASTER, PLAY};
use crate::api::test_router;
use crate::flags::store::{Origin, SETTLE_LIMIT};
use crate::flags::{FlagStore, DECLARED};
use crate::offer::testing::state_providing;
use crate::provider_set::ProviderSet;
use crate::scraper::table_provider::TableProvider;
use crate::sources::by_number::testing::StoodIn;
use crate::sources::registry;
use crate::sources::Audio;

#[tokio::test]
async fn a_source_switched_off_in_settings_is_not_asked_by_the_next_play() {
    let kitsu = kitsu().await;
    let seated = seated(&kitsu, true, &Holding::everything());
    let app = test_router(Arc::clone(&seated.state));
    let [first, _] = by_number();

    let read = told(send(&app, "GET", "/api/settings", None).await).await;
    let mut config: Value = serde_json::from_str(&read.body).expect("the settings");
    config["sources_off"] = json!([first.label()]);
    let saved = send(&app, "PUT", "/api/settings", Some(&config.to_string())).await;
    assert!(saved.status().is_success(), "{}", saved.status());

    let played = told(send(&app, "POST", "/api/play", Some(PLAY)).await).await;
    assert_eq!(played.status, StatusCode::OK, "{}", played.body);
    // The source switched off logged no request; the next one served.
    let [off, next] = &seated.sites;
    assert_eq!(off.asked(), [], "the source switched off was asked");
    assert_eq!(
        next.resolved(),
        [Audio::Sub],
        "the next source did not play"
    );
}

/// How long past the store's limit a request whose flags were never
/// decided may take, on a paused clock: none of it is waited on.
const MARGIN: Duration = Duration::from_millis(100);

#[tokio::test(start_paused = true)]
async fn with_the_flags_never_decided_a_search_and_a_play_end_within_the_limit_the_released_way() {
    // Nothing here is asked over the network: on a paused clock a
    // request out to a server lets the clock run on to the next timer,
    // which would be the limit this test holds the requests to.
    let kitsu = kitsu().await;
    // Seated as [`seated`] seats a play, with a launch whose flags file
    // never arrives.
    let walk = registry::legacy_walk();
    let rows = [(7001, 1), (7002, 2)];
    let table = Arc::new(
        TableProvider::one_show(
            "Show 1",
            ("show-1-7", "Show 1"),
            &rows,
            &[7001, 7002],
            MASTER,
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
    let flags = FlagStore::pending(DECLARED);
    let state = state_providing(&kitsu.uri(), flags.clone(), providers);
    // The search's page, as a search before it kept it.
    crate::cache::meta_cache_put(
        &state.cache_pool,
        &format!("{}0:show", crate::cache::families::KITSU_SEARCH),
        r#"{"hits":[],"next_offset":null}"#,
        3600,
    )
    .expect("the page is kept");
    let app = test_router(Arc::clone(&state));

    let started = tokio::time::Instant::now();
    let searched = tokio::time::timeout(
        SETTLE_LIMIT + MARGIN,
        send(
            &app,
            "POST",
            "/api/kitsu/search",
            Some(r#"{"query":"show"}"#),
        ),
    )
    .await
    .expect("the search waited past the store's limit");
    assert_eq!(searched.status(), StatusCode::OK);
    assert!(!flags.is_settled(), "the search waited out the flags");

    let uri = format!("/api/play/stream?{}", query_of(&with(&json!({}))));
    let played = tokio::time::timeout_at(started + SETTLE_LIMIT + MARGIN, async {
        told(send(&app, "GET", &uri, None).await).await
    })
    .await
    .expect("the play waited past the store's limit");
    assert_eq!(played.status, StatusCode::OK);
    // The released play's own search, by the walk's provider: no site
    // asked by number was asked.
    let searching = format!(
        r#"{{"kind":"searching","provider":"{}"}}"#,
        registry::legacy_walk()[0].label()
    );
    assert!(played.body.contains(&searching), "{}", played.body);
    assert!(played.body.contains("event: done"), "{}", played.body);
    assert!(sites.iter().all(|site| site.asked().is_empty()));
    assert!(!table.asked().is_empty(), "the released walk was not asked");
    assert_eq!(flags.origin(), Origin::Defaults);
    assert_eq!(
        crate::offer::mode::of(&state).await,
        crate::offer::Mode::Legacy
    );
    assert_eq!(
        kitsu.received_requests().await.expect("requests").len(),
        0,
        "a request went out over the network"
    );
}
