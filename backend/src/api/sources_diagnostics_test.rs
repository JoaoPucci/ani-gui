//! What Diagnostics is told of the video sources: each source's
//! health, trusts with how long their evidence holds, its counts, its
//! entry in the dub self-check's record, and the shows a play could
//! not ask by number. Only in the video sources' mode.
//!
//! The sources are named by their place in the order and their own
//! descriptors: this file names none.

use std::sync::Arc;

use axum::http::StatusCode;
use http_body_util::BodyExt;
use serde_json::{json, Value};

use super::play_routes::tests::{kitsu, seated, send, with, Holding};
use crate::api::test_router;
use crate::app::AppState;
use crate::sources::counts::{self, Length};
use crate::sources::dub::install::{self, Hit, Record, Watched};
use crate::sources::health::{self, Failure, Outcome};
use crate::sources::registry::{self, ORDER};
use crate::sources::trusts::expiry::expiry;
use crate::sources::verdicts::{self, Card, Dub};
use crate::sources::Addressing;

async fn diagnostics(state: &Arc<AppState>) -> Value {
    let app = test_router(Arc::clone(state));
    let response = send(&app, "GET", "/api/sources/diagnostics", None).await;
    assert_eq!(response.status(), StatusCode::OK);
    let bytes = response
        .into_body()
        .collect()
        .await
        .expect("the body")
        .to_bytes();
    serde_json::from_slice(&bytes).expect("json")
}

fn today() -> i64 {
    crate::foundation::ceiling::today_in_japan(crate::sources::facts::now())
}

/// The row a trust is shown as.
fn trust_row(check: &str, trust: &crate::sources::trusts::Trust) -> Value {
    let because = trust.because();
    let mut row = json!({
        "check": check,
        "standing": trust.standing(),
        "study": because.study,
        "sample": because.sample,
        "measured_on": because.measured_on,
        "expired": false,
    });
    if trust.is_trusted() {
        let expiry = expiry(because.measured_on, today()).expect("a date");
        row["good_through"] = json!(expiry.good_through);
        row["days_left"] = json!(expiry.days_left);
        row["expired"] = json!(expiry.expired());
    }
    row
}

fn write_record(state: &AppState, record: &Record) {
    std::fs::create_dir_all(&state.state_dir).expect("the state directory");
    std::fs::write(
        install::path_in(&state.state_dir),
        serde_json::to_vec(record).expect("record"),
    )
    .expect("write the record");
}

#[tokio::test]
async fn with_the_switch_off_diagnostics_is_told_nothing_of_the_sources() {
    let kitsu = kitsu().await;
    let seated = seated(&kitsu, false, &Holding::everything());
    let told = diagnostics(&seated.state).await;
    assert_eq!(told["sources"], json!([]));
    assert_eq!(told["order"], json!([]));
    assert_eq!(told["unasked"], json!([]));
}

#[tokio::test]
async fn each_source_is_told_with_its_health_and_its_trusts_and_their_expiry() {
    let kitsu = kitsu().await;
    let seated = seated(&kitsu, true, &Holding::everything());
    let down = ORDER[1];
    health::record(
        &seated.state.cache_pool,
        down,
        Outcome::Failed(Failure::AtOnce),
        1_765_000_000,
    );
    let told = diagnostics(&seated.state).await;
    let sources = told["sources"].as_array().expect("sources");
    assert_eq!(sources.len(), ORDER.len());
    for (row, id) in sources.iter().zip(ORDER) {
        let descriptor = id.descriptor();
        assert_eq!(row["id"], id.label());
        assert_eq!(row["name"], descriptor.name);
        assert_eq!(row["on"], true);
        assert_eq!(
            row["by_number"],
            descriptor.addressing == Addressing::ByTrackerNumber
        );
        let trusts: Vec<Value> = descriptor
            .trusts
            .checks()
            .iter()
            .map(|(check, trust)| trust_row(check, trust))
            .collect();
        assert_eq!(row["trusts"], json!(trusts), "{}", id.label());
        if *id == down {
            assert_eq!(row["reachable"], false);
            assert_eq!(row["since"], 1_765_000_000);
            assert_eq!(row["strikes"], 1);
            assert!(row["next_trial_at"].is_u64());
        } else {
            assert_eq!(row["reachable"], true);
            assert_eq!(row["strikes"], 0);
            assert!(row.get("since").is_none() && row.get("next_trial_at").is_none());
        }
    }
    let order: Vec<Value> = registry::own_trusts()
        .iter()
        .map(|(check, trust)| trust_row(check, trust))
        .collect();
    assert_eq!(told["order"], json!(order));
}

#[tokio::test]
async fn each_sources_counts_are_its_own() {
    let kitsu = kitsu().await;
    let seated = seated(&kitsu, true, &Holding::everything());
    let pool = &seated.state.cache_pool;
    verdicts::count_dub(pool, ORDER[0], Dub::SameAsSub);
    verdicts::count_dub(pool, ORDER[0], Dub::OnTrust);
    verdicts::count_card(pool, ORDER[0], Card::NotKnown);
    counts::count(pool, ORDER[0], Length::FarAlone);
    let told = diagnostics(&seated.state).await;
    let first = &told["sources"][0];
    assert_eq!(
        first["dub"],
        json!({ "tracks_with_dub": 0, "tracks_no_dub": 0, "real": 0,
                "same_as_sub": 1, "unknown": 0, "on_trust": 1 })
    );
    assert_eq!(first["cards"], json!({ "yes": 0, "no": 0, "not_known": 1 }));
    assert_eq!(
        first["length"],
        json!({ "near": 0, "far_confirmed": 0, "far_lost": 0,
                "far_alone": 1, "no_kitsu_length": 0 })
    );
    assert_eq!(told["sources"][1]["dub"]["same_as_sub"], 0);
}

#[tokio::test]
async fn the_self_checks_record_is_told_per_source_hits_and_all() {
    let kitsu = kitsu().await;
    let seated = seated(&kitsu, true, &Holding::everything());
    let hit = Hit {
        at: 1_765_000_000,
        kitsu_id: "1".into(),
        title: "Show 1".into(),
        episode: "3".into(),
    };
    let mut record = Record::default();
    record.sources.insert(
        ORDER[0].label().to_string(),
        Watched {
            offset: Some(4),
            seen: 21,
            sampled: 2,
            clean: 1,
            unknown: 0,
            hits: vec![hit],
            full_check_since: Some(1_765_000_000),
            rechecking: None,
        },
    );
    record.sources.insert(
        ORDER[1].label().to_string(),
        Watched {
            full_check_since: Some(install::UNREADABLE_SINCE),
            rechecking: Some(7),
            ..Watched::default()
        },
    );
    write_record(&seated.state, &record);
    let told = diagnostics(&seated.state).await;
    assert_eq!(told["self_check_readable"], true);
    assert_eq!(told["recheck_of"], crate::sources::dub::sample::RECHECK);
    assert_eq!(
        told["sources"][0]["self_check"],
        json!({ "seen": 21, "sampled": 2, "clean": 1, "unknown": 0,
                "hits": [{ "at": 1_765_000_000u64, "kitsu_id": "1", "title": "Show 1", "episode": "3" }],
                "full_check_since": 1_765_000_000u64 })
    );
    assert_eq!(
        told["sources"][1]["self_check"],
        json!({ "seen": 0, "sampled": 0, "clean": 0, "unknown": 0, "hits": [],
                "full_check_since": 0, "rechecking": 7 })
    );
    assert!(
        told["sources"][2].get("self_check").is_none(),
        "no entry, nothing told"
    );
}

#[tokio::test]
async fn a_record_that_cannot_be_read_is_told_as_unreadable_not_as_empty() {
    for unreadable in ["does not parse", "cannot be read"] {
        let kitsu = kitsu().await;
        let seated = seated(&kitsu, true, &Holding::everything());
        std::fs::create_dir_all(&seated.state.state_dir).expect("the state directory");
        let path = install::path_in(&seated.state.state_dir);
        if unreadable == "does not parse" {
            std::fs::write(&path, "not json").expect("write");
        } else {
            std::fs::create_dir_all(&path).expect("a directory where the record goes");
        }
        let told = diagnostics(&seated.state).await;
        assert_eq!(told["self_check_readable"], false, "{unreadable}");
        for row in told["sources"].as_array().expect("sources") {
            assert!(row.get("self_check").is_none(), "{unreadable}: {row}");
        }
        assert!(path.exists(), "{unreadable}: reading it changes nothing");
    }
}

#[tokio::test]
async fn a_play_of_a_show_whose_entry_is_shared_unexplained_is_told_why_it_was_not_asked_by_number()
{
    let kitsu = kitsu().await;
    let seated = seated(&kitsu, true, &Holding::everything());
    crate::cache::meta_cache_put(
        &seated.state.cache_pool,
        &format!("{}1:m1", crate::cache::families::FOUNDATION_FILING),
        "\"Unexplained\"",
        3600,
    )
    .expect("seed the filing");
    let app = test_router(Arc::clone(&seated.state));
    let asked = with(&json!({})).to_string();
    let response = send(&app, "POST", "/api/play", Some(&asked)).await;
    assert_eq!(response.status(), StatusCode::OK);
    for site in &seated.sites {
        assert!(site.asked().is_empty(), "not asked by number");
    }
    let told = diagnostics(&seated.state).await;
    let unasked = told["unasked"].as_array().expect("unasked");
    assert_eq!(unasked.len(), 1, "{unasked:?}");
    assert_eq!(unasked[0]["kitsu_id"], "1");
    assert_eq!(unasked[0]["title"], "Show 1");
    assert_eq!(unasked[0]["why"], "unexplained");
    assert!(unasked[0].get("episode").is_none());
    assert!(unasked[0]["at"].as_u64().is_some_and(|at| at > 0));
}

#[tokio::test]
async fn a_play_asked_by_number_leaves_nothing_to_tell() {
    let kitsu = kitsu().await;
    let seated = seated(&kitsu, true, &Holding::everything());
    let app = test_router(Arc::clone(&seated.state));
    let asked = with(&json!({})).to_string();
    let response = send(&app, "POST", "/api/play", Some(&asked)).await;
    assert_eq!(response.status(), StatusCode::OK);
    assert_eq!(diagnostics(&seated.state).await["unasked"], json!([]));
}

#[tokio::test]
async fn each_source_says_whether_this_build_can_make_it() {
    let kitsu = kitsu().await;
    let seated = seated(&kitsu, true, &Holding::everything());
    let told = diagnostics(&seated.state).await;
    let usable = crate::sources::listed::usable_here(&seated.state);
    for (row, id) in told["sources"]
        .as_array()
        .expect("sources")
        .iter()
        .zip(ORDER)
    {
        assert_eq!(row["usable_here"], json!(usable(*id)), "{row}");
    }
}
