//! The video sources' switch turned back off over a history written
//! while it was on.
//!
//! With the switch on, a play is filed under the show's Kitsu entry
//! (`kitsu:<id>`, [`crate::history::neutral`]); a released version
//! filed it under the provider's show key. A launch with the switch
//! withdrawn finds both rows for one show, the Kitsu-filed one the
//! later watch. It has to resume from that one, play the next episode
//! the released way, and leave the Kitsu-filed row where it is, the
//! start-up sweep included: a rollback that dropped it, or resumed from
//! the older provider row, would send Continue back to an episode
//! already watched.

use std::sync::Arc;

use axum::http::StatusCode;
use axum::Router;
use serde_json::{json, Value};
use wiremock::matchers::{method, path};
use wiremock::{Mock, MockServer, ResponseTemplate};

use super::tests::{history, seated_with, send, told, with, Holding};
use crate::api::test_router;
use crate::history::HistoryEntry;
use crate::sources::registry;

/// When the released row's watch was, and the later one filed under
/// the Kitsu entry.
const EARLIER: i64 = 1_792_400_000_000;
const LATER: i64 = 1_792_500_000_000;

/// Kitsu answering for show 1 as twelve finished episodes, alone on
/// MyAnimeList's entry 1.
async fn kitsu_of_twelve() -> MockServer {
    let server = MockServer::start().await;
    let entry = json!({
        "data": { "id": "1", "type": "anime", "attributes": {
            "canonicalTitle": "Show 1", "titles": { "en_jp": "Show 1" }, "abbreviatedTitles": [],
            "slug": "show-1", "synopsis": "", "startDate": "1998-04-03", "endDate": "1998-06-19",
            "episodeCount": 12, "subtype": "TV", "status": "finished",
            "posterImage": null, "coverImage": null }},
        "included": [{ "id": "m1", "type": "mappings",
            "attributes": { "externalSite": "myanimelist/anime", "externalId": "1" } }]
    });
    let mapped = json!({
        "data": [{ "id": "m1", "type": "mappings",
                   "relationships": { "item": { "data": { "type": "anime", "id": "1" } } } }],
        "included": [{ "id": "1", "type": "anime", "attributes": {
            "canonicalTitle": "Show 1", "titles": {}, "abbreviatedTitles": [],
            "episodeCount": 12, "startDate": "1998-04-03", "endDate": "1998-06-19",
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

fn all_twelve() -> Holding {
    let every: Vec<u32> = (1..=12).collect();
    Holding {
        sites: [every.clone(), every.clone()],
        listing: every,
    }
}

/// The row a released version wrote for show 1: the walked provider's
/// key, its title, at `episode`, watched at [`EARLIER`].
fn released_row(episode: &str) -> HistoryEntry {
    HistoryEntry {
        ep_no: episode.into(),
        id: format!("{}:show-1-7", registry::legacy_walk()[0].label()),
        title: "Show One (TV)".into(),
        watched_at: Some(EARLIER),
        kitsu_id: Some("1".into()),
        own_number: true,
    }
}

/// The row a play with the switch on wrote for show 1, at `episode`,
/// watched at [`LATER`]: filed under the Kitsu entry, as
/// `with_the_switch_on_a_play_is_served_by_the_first_source_and_kept_under_its_kitsu_entry`
/// holds it.
fn kitsu_row(episode: &str) -> HistoryEntry {
    HistoryEntry {
        ep_no: episode.into(),
        id: "kitsu:1".into(),
        title: "Show 1".into(),
        watched_at: Some(LATER),
        kitsu_id: Some("1".into()),
        own_number: true,
    }
}

async fn json_of(app: &Router, uri: &str) -> Value {
    let told = told(send(app, "GET", uri, None).await).await;
    assert_eq!(told.status, StatusCode::OK, "{uri}: {}", told.body);
    serde_json::from_str(&told.body).expect("an answer")
}

/// The id and episode of each row `/api/history` lists.
async fn listed(app: &Router) -> Vec<(String, String)> {
    let rows = json_of(app, "/api/history").await;
    rows.as_array()
        .expect("a list")
        .iter()
        .map(|row| {
            (
                row["id"].as_str().expect("an id").to_owned(),
                row["ep_no"].as_str().expect("an episode").to_owned(),
            )
        })
        .collect()
}

#[tokio::test]
async fn with_the_switch_off_a_later_row_filed_under_the_kitsu_entry_is_where_the_show_resumes() {
    let kitsu = kitsu_of_twelve().await;
    let seated = seated_with(&kitsu, false, &all_twelve(), "Show 1", |table| table);
    let (released, filed) = (released_row("5"), kitsu_row("7"));
    // The Kitsu-filed row first in the file: the later stamp, not file
    // order, is what picks it.
    crate::history::write_atomic(
        &seated.state.history_path,
        &[filed.clone(), released.clone()],
    )
    .expect("history");
    let app = test_router(Arc::clone(&seated.state));

    // Both rows are listed, and the show resumes from the later one.
    let mut rows = listed(&app).await;
    rows.sort();
    let mut expected = vec![
        (released.id.clone(), "5".to_owned()),
        ("kitsu:1".to_owned(), "7".to_owned()),
    ];
    expected.sort();
    assert_eq!(rows, expected);
    let resume = json_of(&app, "/api/history/by-kitsu/1").await;
    assert_eq!(
        (&resume["id"], &resume["ep_no"]),
        (&json!("kitsu:1"), &json!("7"))
    );

    // The next episode plays the released way: the walked provider is
    // asked, no source is.
    let asked = with(&json!({ "episode": "8", "episode_count": 12 })).to_string();
    let played = told(send(&app, "POST", "/api/play", Some(&asked)).await).await;
    assert_eq!(played.status, StatusCode::OK, "{}", played.body);
    let session: Value = serde_json::from_str(&played.body).expect("a session");
    assert_eq!(session["episode"], "8");
    assert!(
        !seated.table.asked().is_empty(),
        "the walked provider was never asked"
    );
    assert!(
        seated.sites.iter().all(|site| site.asked().is_empty()),
        "a source was asked with the switch off"
    );
    let marked = send(&app, "POST", "/api/play/mark-watched", Some(&asked)).await;
    assert_eq!(marked.status(), StatusCode::NO_CONTENT);

    // The watch lands on the released row; the Kitsu-filed row is as it
    // was, and the show resumes from the new watch.
    let after = history(&seated.state);
    assert_eq!(after.len(), 2, "{after:?}");
    let on_released = after
        .iter()
        .find(|r| r.id == released.id)
        .expect("the released row");
    assert_eq!(on_released.ep_no, "8");
    assert!(
        on_released.watched_at.is_some_and(|at| at > LATER),
        "{on_released:?}"
    );
    assert!(after.contains(&filed), "{after:?}");
    let resume = json_of(&app, "/api/history/by-kitsu/1").await;
    assert_eq!(
        (&resume["id"], &resume["ep_no"]),
        (&json!(released.id), &json!("8"))
    );

    // The next launch's sweep leaves both rows as they are.
    let report = crate::retired_provider::sweep(&seated.state);
    assert!(report.is_empty(), "{report:?}");
    assert_eq!(history(&seated.state), after);
}

#[tokio::test]
async fn with_the_switch_off_a_kitsu_filed_row_alone_resumes_and_plays_the_released_way() {
    // A show first watched with the switch on: its one row is filed
    // under the Kitsu entry. Withdrawn, the switch leaves the show
    // where it was: it resumes from that row, and the next episode
    // plays the released way and is filed under the provider's key.
    let kitsu = kitsu_of_twelve().await;
    let seated = seated_with(&kitsu, false, &all_twelve(), "Show 1", |table| table);
    let filed = kitsu_row("3");
    crate::history::write_atomic(&seated.state.history_path, std::slice::from_ref(&filed))
        .expect("history");
    let app = test_router(Arc::clone(&seated.state));

    let resume = json_of(&app, "/api/history/by-kitsu/1").await;
    assert_eq!(
        (&resume["id"], &resume["ep_no"]),
        (&json!("kitsu:1"), &json!("3"))
    );

    let asked = with(&json!({ "episode": "4", "episode_count": 12 })).to_string();
    let played = told(send(&app, "POST", "/api/play", Some(&asked)).await).await;
    assert_eq!(played.status, StatusCode::OK, "{}", played.body);
    assert!(
        !seated.table.asked().is_empty(),
        "the walked provider was never asked"
    );
    assert!(
        seated.sites.iter().all(|site| site.asked().is_empty()),
        "a source was asked with the switch off"
    );
    let marked = send(&app, "POST", "/api/play/mark-watched", Some(&asked)).await;
    assert_eq!(marked.status(), StatusCode::NO_CONTENT);

    let after = history(&seated.state);
    assert_eq!(after.len(), 2, "{after:?}");
    assert!(after.contains(&filed), "{after:?}");
    let resume = json_of(&app, "/api/history/by-kitsu/1").await;
    assert_eq!(
        (&resume["id"], &resume["ep_no"]),
        (&json!(released_row("4").id), &json!("4"))
    );

    let report = crate::retired_provider::sweep(&seated.state);
    assert!(report.is_empty(), "{report:?}");
    assert_eq!(history(&seated.state), after);
}
