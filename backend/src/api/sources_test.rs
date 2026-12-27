//! The Settings list's two routes: the sources as the list draws them,
//! and "Check now". Only in the video sources' mode: with the switch
//! off both answer an empty list and ask nobody.
//!
//! The sources are named by their place in the order and their own
//! descriptors: this file names none.

use std::sync::Arc;

use axum::body::Body;
use axum::http::{Request, StatusCode};
use serde_json::{json, Value};
use tower::ServiceExt;

use super::tests::body_string;
use crate::app::AppState;
use crate::config::{write_config, Config};
use crate::error::AniError;
use crate::offer::mode::decided;
use crate::offer::testing::{state_providing, NOWHERE};
use crate::provider_set::ProviderSet;
use crate::scraper::table_provider::TableProvider;
use crate::scratch::Scratch;
use crate::sources::by_number::site::Pages;
use crate::sources::by_number::testing::StoodIn;
use crate::sources::health::{self, Failure, Health, Outcome};
use crate::sources::registry::{self, SourceId, ORDER};
use crate::sources::{Addressing, Audio};

/// The sources asked by number, in their order.
fn by_number() -> Vec<SourceId> {
    ORDER
        .iter()
        .copied()
        .filter(|id| id.descriptor().addressing == Addressing::ByTrackerNumber)
        .collect()
}

/// The source with a list of its own.
fn lister() -> SourceId {
    *ORDER
        .iter()
        .find(|id| id.descriptor().addressing == Addressing::ByOwnListing)
        .expect("a source with a list of its own")
}

/// A site that never answers.
struct Silent;

#[async_trait::async_trait]
impl Pages for Silent {
    async fn has(&self, _: u32, _: u32, _: Audio) -> Result<bool, AniError> {
        Err(AniError::Network)
    }

    async fn resolve(
        &self,
        _: u32,
        _: u32,
        _: Audio,
        _: &str,
    ) -> Result<Option<crate::scraper::provider::ResolvedStream>, crate::scraper::direct::Staged>
    {
        Err(crate::scraper::direct::Staged {
            stage: crate::scraper::direct::Stage::Page,
            error: AniError::Network,
        })
    }
}

struct Seated {
    state: Scratch<Arc<AppState>>,
    sites: Vec<Arc<StoodIn>>,
    table: Arc<TableProvider>,
}

/// A state in the video sources' mode where `missing`, a source asked
/// by number, has no site stood in: this build cannot make it.
fn seat_without(missing: SourceId) -> Scratch<Arc<AppState>> {
    seat_with(missing, None)
}

/// A site whose every request the app's own gate holds back.
struct GateHeld;

#[async_trait::async_trait]
impl Pages for GateHeld {
    async fn has(&self, _: u32, _: u32, _: Audio) -> Result<bool, AniError> {
        Err(AniError::GateRefused)
    }

    async fn resolve(
        &self,
        _: u32,
        _: u32,
        _: Audio,
        _: &str,
    ) -> Result<Option<crate::scraper::provider::ResolvedStream>, crate::scraper::direct::Staged>
    {
        Err(crate::scraper::direct::Staged {
            stage: crate::scraper::direct::Stage::Page,
            error: AniError::GateRefused,
        })
    }
}

/// A state in the video sources' mode where `odd`, a source asked by
/// number, has `site` stood in, or none at all.
fn seat_with(odd: SourceId, site: Option<Arc<dyn Pages>>) -> Scratch<Arc<AppState>> {
    let walk = registry::legacy_walk();
    let table = Arc::new(TableProvider::new().answering_as(walk[0]));
    let mut providers = ProviderSet::listing(walk).with_stub(table);
    for id in by_number() {
        if id != odd {
            providers = providers.with_site(id, Arc::new(StoodIn::holding(1, [1])));
        } else if let Some(site) = site.clone() {
            providers = providers.with_site(id, site);
        }
    }
    let state = state_providing(NOWHERE, decided(true), providers);
    write_config(&state.config_path, &Config::default()).expect("settings written");
    state
}

/// A state with the switch `on` or off, a site stood in for each
/// source asked by number (`silent` for the first), the listing
/// source's site `table`, and `off` switched off.
fn seat(on: bool, off: &[SourceId], silent: bool, table: TableProvider) -> Seated {
    let walk = registry::legacy_walk();
    let table = Arc::new(table.answering_as(walk[0]));
    let mut providers = ProviderSet::listing(walk).with_stub(Arc::clone(&table));
    let mut sites = Vec::new();
    for (i, id) in by_number().into_iter().enumerate() {
        let site = Arc::new(StoodIn::holding(1, [1]));
        sites.push(Arc::clone(&site));
        providers = if silent && i == 0 {
            providers.with_site(id, Arc::new(Silent))
        } else {
            providers.with_site(id, site)
        };
    }
    let state = state_providing(NOWHERE, decided(on), providers);
    let config = Config {
        sources_off: off.iter().map(|id| id.label().to_string()).collect(),
        ..Config::default()
    };
    write_config(&state.config_path, &config).expect("settings written");
    Seated {
        state,
        sites,
        table,
    }
}

async fn send(
    state: &Arc<AppState>,
    method: &str,
    uri: &str,
    body: Option<Value>,
) -> (StatusCode, Value) {
    let mut request = Request::builder().method(method).uri(uri);
    if body.is_some() {
        request = request.header("content-type", "application/json");
    }
    let body = body.map_or_else(Body::empty, |b| Body::from(b.to_string()));
    let response = super::test_router(Arc::clone(state))
        .oneshot(request.body(body).expect("req"))
        .await
        .expect("oneshot");
    let status = response.status();
    let text = body_string(response).await;
    (status, serde_json::from_str(&text).unwrap_or(Value::Null))
}

async fn list(state: &Arc<AppState>) -> Vec<Value> {
    let (status, body) = send(state, "GET", "/api/sources", None).await;
    assert_eq!(status, StatusCode::OK, "{body}");
    body["sources"].as_array().expect("a list").clone()
}

async fn check(state: &Arc<AppState>, id: SourceId) -> (StatusCode, Value) {
    send(
        state,
        "POST",
        "/api/sources/check",
        Some(json!({ "source": id.label() })),
    )
    .await
}

fn row(rows: &[Value], id: SourceId) -> Value {
    rows.iter()
        .find(|r| r["id"] == id.label())
        .cloned()
        .unwrap_or_else(|| panic!("no row for {id:?} in {rows:?}"))
}

#[tokio::test]
async fn with_the_switch_off_the_list_is_empty_and_a_check_asks_nobody() {
    let seated = seat(false, &[], false, TableProvider::new());

    assert!(list(&seated.state).await.is_empty());
    let (status, body) = check(&seated.state, by_number()[0]).await;

    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(body, json!({ "sources": [], "checked": false }));
    assert!(seated.sites[0].asked().is_empty());
    assert!(seated.table.asked().is_empty());
}

#[tokio::test]
async fn every_source_is_listed_in_its_order_with_what_the_list_draws() {
    let seated = seat(true, &[], false, TableProvider::new());

    let rows = list(&seated.state).await;

    let ids: Vec<&str> = rows.iter().map(|r| r["id"].as_str().expect("id")).collect();
    let labels: Vec<&str> = ORDER.iter().map(|id| id.label()).collect();
    assert_eq!(ids, labels);
    for id in ORDER {
        let row = row(&rows, *id);
        let line = registry::settings::line(*id);
        assert_eq!(row["name"], id.descriptor().name);
        assert_eq!(row["sites"], json!(id.descriptor().sites));
        assert_eq!(row["line"]["key"], line.key);
        assert_eq!(
            row["line"].get("about").cloned(),
            line.about.map(|about| json!(about.descriptor().name))
        );
        assert_eq!(row["on"], true);
        assert_eq!(row["locked"], false);
        assert_eq!(row["usable_here"], true);
        assert_eq!(row["reachable"], true);
        assert_eq!(row["strikes"], 0);
        assert_eq!(row["still_served_by"], json!([]));
        let servers: Vec<&str> = registry::settings::servers_listed(*id)
            .iter()
            .map(|of| of.descriptor().name)
            .collect();
        assert_eq!(row["servers_of"], json!(servers));
    }
    // Asking for the list asks no site.
    assert!(seated.sites.iter().all(|s| s.asked().is_empty()));
    assert!(seated.table.asked().is_empty());
}

#[tokio::test]
async fn a_source_down_says_since_when_its_strikes_and_its_next_trial() {
    let seated = seat(true, &[], false, TableProvider::new());
    let first = by_number()[0];
    health::record(
        &seated.state.cache_pool,
        first,
        Outcome::Failed(Failure::AtOnce),
        1_000,
    );
    let Health::Down {
        since,
        strikes,
        next_trial_at,
    } = health::kept(&seated.state.cache_pool, first)
    else {
        panic!("down");
    };

    let row = row(&list(&seated.state).await, first);

    assert_eq!(row["reachable"], false);
    assert_eq!(row["since"], since);
    assert_eq!(row["strikes"], strikes);
    assert_eq!(row["next_trial_at"], next_trial_at);
}

#[tokio::test]
async fn the_last_source_left_on_is_locked_and_the_others_say_who_still_plays_their_servers() {
    let off = by_number();
    let seated = seat(true, &off, false, TableProvider::new());

    let rows = list(&seated.state).await;

    let last = row(&rows, lister());
    assert_eq!(
        (last["on"].clone(), last["locked"].clone()),
        (json!(true), json!(true))
    );
    for id in &off {
        let row = row(&rows, *id);
        assert_eq!(row["on"], false);
        assert_eq!(row["locked"], false);
        assert_eq!(row["still_served_by"], json!([lister().descriptor().name]));
    }
}

#[tokio::test]
async fn check_now_brings_a_source_back_when_its_site_answers() {
    let seated = seat(true, &[], false, TableProvider::new());
    let first = by_number()[0];
    health::record(
        &seated.state.cache_pool,
        first,
        Outcome::Failed(Failure::AtOnce),
        1_000,
    );

    let (status, body) = check(&seated.state, first).await;

    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(
        seated.sites[0].asked(),
        [(registry::check::ENTRY, 1)],
        "one request, for the first episode of the probe's entry"
    );
    let rows = body["sources"].as_array().expect("a list");
    assert_eq!(row(rows, first)["reachable"], true);
    assert!(matches!(
        health::kept(&seated.state.cache_pool, first),
        Health::Up { .. }
    ));
    // Nobody else was asked.
    assert!(seated.sites[1].asked().is_empty());
    assert!(seated.table.asked().is_empty());
}

#[tokio::test]
async fn check_now_takes_a_source_down_when_its_site_does_not_answer() {
    let seated = seat(true, &[], true, TableProvider::new());
    let first = by_number()[0];

    let (status, body) = check(&seated.state, first).await;

    assert_eq!(status, StatusCode::OK, "{body}");
    let rows = body["sources"].as_array().expect("a list");
    assert_eq!(row(rows, first)["reachable"], false);
    assert!(matches!(
        health::kept(&seated.state.cache_pool, first),
        Health::Down { strikes: 1, .. }
    ));
}

#[tokio::test(start_paused = true)]
async fn check_now_takes_a_source_down_when_its_site_does_not_answer_in_time() {
    // The viewer asked whether the site answers, and it did not within
    // the check's time: the row and the page say it is not reachable.
    // The check is a trial, not one slow answer among a play's.
    let seated = seat(true, &[], false, TableProvider::new().stalling());

    let (status, body) = check(&seated.state, lister()).await;

    assert_eq!(status, StatusCode::OK, "{body}");
    let rows = body["sources"].as_array().expect("a list");
    assert_eq!(row(rows, lister())["reachable"], false);
    assert!(matches!(
        health::kept(&seated.state.cache_pool, lister()),
        Health::Down { strikes: 1, .. }
    ));
}

#[tokio::test]
async fn check_now_asks_the_listing_source_one_search() {
    let seated = seat(true, &[], false, TableProvider::new());

    let (status, body) = check(&seated.state, lister()).await;

    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(seated.table.searched(), [registry::check::TITLE]);
    assert!(seated.sites.iter().all(|s| s.asked().is_empty()));

    let down = seat(true, &[], false, TableProvider::unreachable());
    let (_, body) = check(&down.state, lister()).await;
    let rows = body["sources"].as_array().expect("a list");
    assert_eq!(row(rows, lister())["reachable"], false);
}

#[tokio::test]
async fn check_now_runs_for_a_source_switched_off_too() {
    let first = by_number()[0];
    let seated = seat(true, &[first], false, TableProvider::new());

    let (status, _) = check(&seated.state, first).await;

    assert_eq!(status, StatusCode::OK);
    assert_eq!(seated.sites[0].asked().len(), 1);
}

#[tokio::test]
async fn check_now_refuses_a_name_this_build_does_not_know() {
    let seated = seat(true, &[], false, TableProvider::new());

    let (status, body) = send(
        &seated.state,
        "POST",
        "/api/sources/check",
        Some(json!({ "source": "a-later-source" })),
    )
    .await;

    assert_eq!(status, StatusCode::BAD_REQUEST, "{body}");
    assert_eq!(body["key"], "error.request.invalid_body");
    assert!(seated.sites.iter().all(|s| s.asked().is_empty()));
    assert!(seated.table.asked().is_empty());
}

#[tokio::test]
async fn check_now_says_whether_it_asked_the_site() {
    let first = by_number()[0];
    let seated = seat(true, &[], false, TableProvider::new());
    let (_, body) = check(&seated.state, first).await;
    assert_eq!(body["checked"], true, "{body}");

    // A source this build cannot make is asked nothing: the answer
    // says so, and its row says nothing of a site nobody asked.
    let state = seat_without(first);
    let (status, body) = check(&state, first).await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(body["checked"], false, "{body}");
    let rows = body["sources"].as_array().expect("a list");
    assert_eq!(row(rows, first)["usable_here"], false);
}

#[tokio::test]
async fn a_check_the_apps_own_gate_holds_back_asked_nothing_and_records_nothing() {
    let first = by_number()[0];
    let state = seat_with(first, Some(Arc::new(GateHeld)));
    health::record(
        &state.cache_pool,
        first,
        Outcome::Failed(Failure::AtOnce),
        1_000,
    );
    let before = health::kept(&state.cache_pool, first);

    let (status, body) = check(&state, first).await;

    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(body["checked"], false, "{body}");
    // Made here, so the gate held it back, not a missing site.
    let rows = body["sources"].as_array().unwrap();
    assert_eq!(row(rows, first)["usable_here"], true, "{body}");
    assert_eq!(health::kept(&state.cache_pool, first), before);
}

#[tokio::test]
async fn each_row_carries_the_stamp_of_its_health_reading_and_a_check_reads_past_a_list_before_it()
{
    let seated = seat(true, &[], false, TableProvider::new());
    let first = by_number()[0];
    let before = list(&seated.state).await;

    let (status, body) = check(&seated.state, first).await;

    assert_eq!(status, StatusCode::OK, "{body}");
    let after = body["sources"].as_array().expect("a list");
    let stamp = |rows: &[Value], id| row(rows, id)["health_stamp"].as_u64().expect("a stamp");
    for &id in ORDER {
        assert!(
            stamp(after, id) > stamp(&before, id),
            "{id:?}: {} then {}",
            stamp(&before, id),
            stamp(after, id)
        );
    }
    assert!(stamp(&before, first) > 0);
}
