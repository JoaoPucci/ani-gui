//! A guessed (≈) Continue card's play with the switch on: the guessed
//! show played through the plan as a guess session, its watch recorded
//! on the card's own history row with no show id, and the guess settled
//! quietly by the source that brings the settle — read beside the play,
//! never waited for, and its site not read at all while that source is
//! off or down. Down, what it remembers still settles the guess;
//! switched off, nothing it remembers does.

use std::sync::Arc;
use std::time::Duration;

use axum::http::StatusCode;
use axum::Router;
use serde_json::{json, Value};

use super::tests::{history, kitsu, seated, seated_with, send, told, with, Holding};
use crate::api::test_router;
use crate::app::AppState;
use crate::history::HistoryEntry;
use crate::sources::health::{self, Failure, Outcome};
use crate::sources::registry::{self, SourceId};

/// A key of the listing source's, for the show `slug` there.
fn listed(slug: &str) -> String {
    format!("{}:{slug}", registry::legacy_walk()[0].label())
}

/// The card's own row: the listing the seated table lists show 1 at.
fn card() -> String {
    listed("show-1-7")
}

/// The source that brings the quiet settle.
fn settler() -> SourceId {
    registry::descriptors()
        .find(|d| d.brings.guess_settle)
        .expect("a source brings the settle")
        .id
}

/// The card's row in the history, as a released play wrote it: titled
/// `title`, on episode 1, watched, recording `kitsu_id`.
fn card_row(state: &AppState, row: &str, title: &str, kitsu_id: Option<&str>) {
    crate::history::upsert_and_write(
        &state.history_path,
        HistoryEntry {
            ep_no: "1".into(),
            id: row.into(),
            title: title.into(),
            watched_at: Some(1_792_400_000_000),
            kitsu_id: kitsu_id.map(str::to_string),
            own_number: true,
        },
    )
    .expect("the card's row");
}

/// A guessed card's play of `row` guessing show 1, with `extra`.
fn guessed(row: &str, extra: &Value) -> String {
    let mut asked = with(&json!({ "kitsu_id": null, "guess_row": row, "guess_id": "1" }));
    for (key, value) in extra.as_object().expect("an object") {
        asked[key] = value.clone();
    }
    asked.to_string()
}

async fn played(app: &Router, body: &str) -> Value {
    let told = told(send(app, "POST", "/api/play", Some(body)).await).await;
    assert_eq!(told.status, StatusCode::OK, "{}", told.body);
    serde_json::from_str(&told.body).expect("a session")
}

async fn marked(app: &Router, body: &str) {
    let marked = send(app, "POST", "/api/play/mark-watched", Some(body)).await;
    assert_eq!(marked.status(), StatusCode::NO_CONTENT);
}

fn ticket_of(answer: &Value) -> u64 {
    assert_eq!(answer["guess_settle"]["state"], "settling", "{answer}");
    answer["guess_settle"]["ticket"]
        .as_u64()
        .unwrap_or_else(|| panic!("a ticket: {answer}"))
}

async fn ended(ticket: u64) -> bool {
    let ended = crate::commands::held_fill::wait_any(&[ticket], Duration::from_secs(10)).await;
    assert_eq!(ended.len(), 1, "the settle's ticket never ended");
    ended[0].1
}

fn the_row(state: &AppState, row: &str) -> HistoryEntry {
    history(state)
        .into_iter()
        .find(|r| r.id == row)
        .unwrap_or_else(|| panic!("no row {row}: {:?}", history(state)))
}

#[tokio::test]
async fn a_guessed_cards_play_is_served_by_the_first_source_and_recorded_on_the_cards_own_row() {
    let kitsu = kitsu().await;
    let (hold, gate) = crate::held::gate();
    let seated = seated_with(&kitsu, true, &Holding::everything(), "Show 1", |table| {
        table.holding_searches(hold)
    });
    card_row(&seated.state, &card(), "The Row's Own Title", None);
    let app = test_router(Arc::clone(&seated.state));

    let answer = played(&app, &guessed(&card(), &json!({ "episode": "2" }))).await;
    assert_eq!(answer["episode"], "2");
    // The first source asked by number served the guessed show.
    assert!(seated.sites[0].asked().contains(&(1, 2)));
    // The settle reads beside the play, and the play did not wait for
    // it: it answered while the read is held.
    let ticket = ticket_of(&answer);
    assert!(answer.get("own_listing").is_none(), "{answer}");
    gate.asked().await;

    // The card's own row has the episode, keeps its own title and no
    // show id; no row is written under the entry's key.
    let row = the_row(&seated.state, &card());
    assert_eq!(row.ep_no, "2");
    assert_eq!(row.title, "The Row's Own Title");
    assert_eq!(row.kitsu_id, None);
    assert!(history(&seated.state).iter().all(|r| r.id != "kitsu:1"));

    // Marked watched before the settle, the watch is the row's, still
    // with no show id.
    marked(&app, &guessed(&card(), &json!({ "episode": "2" }))).await;
    let row = the_row(&seated.state, &card());
    assert_ne!(row.watched_at, Some(1_792_400_000_000));
    assert_eq!(row.kitsu_id, None);
    assert_eq!(history(&seated.state).len(), 1);
    gate.release();
    assert!(ended(ticket).await, "the listing picked is the row's own");
}

#[tokio::test]
async fn a_guessed_cards_play_recorded_later_leaves_the_cards_row_until_its_mark() {
    // A Continue click resolves its play asking to be recorded later:
    // the card's row stays as it was while the play resolves, and the
    // mark-watched sent once the player opened records the watch on it.
    let kitsu = kitsu().await;
    let seated = seated(&kitsu, true, &Holding::everything());
    card_row(&seated.state, &card(), "The Row's Own Title", None);
    let app = test_router(Arc::clone(&seated.state));

    let asked = guessed(&card(), &json!({ "episode": "2", "record_later": true }));
    let answer = played(&app, &asked).await;
    assert_eq!(answer["episode"], "2");
    // The quiet settle the play started has run its course: nothing it
    // started writes the row either.
    if answer["guess_settle"]["state"] == "settling" {
        ended(ticket_of(&answer)).await;
    }
    let row = the_row(&seated.state, &card());
    assert_eq!(row.ep_no, "1");
    assert_eq!(row.watched_at, Some(1_792_400_000_000));
    assert_eq!(history(&seated.state).len(), 1);

    marked(&app, &guessed(&card(), &json!({ "episode": "2" }))).await;
    let row = the_row(&seated.state, &card());
    assert_eq!(row.ep_no, "2");
    assert_ne!(row.watched_at, Some(1_792_400_000_000));
    assert_eq!(row.title, "The Row's Own Title");
    assert!(history(&seated.state).iter().all(|r| r.id != "kitsu:1"));
}

#[tokio::test]
async fn a_settle_that_lands_mid_play_lets_the_watch_record_the_show() {
    let kitsu = kitsu().await;
    let (hold, gate) = crate::held::gate();
    let seated = seated_with(&kitsu, true, &Holding::everything(), "Show 1", |table| {
        table.holding_searches(hold)
    });
    card_row(&seated.state, &card(), "Show 1", None);
    let app = test_router(Arc::clone(&seated.state));

    let answer = played(&app, &guessed(&card(), &json!({}))).await;
    let ticket = ticket_of(&answer);
    marked(&app, &guessed(&card(), &json!({}))).await;
    assert_eq!(the_row(&seated.state, &card()).kitsu_id, None);

    // The read lands while the episode plays: the guess settled.
    gate.asked().await;
    gate.release();
    assert!(ended(ticket).await);

    // The page records the episode again with the show's id, and the
    // row records it.
    marked(&app, &guessed(&card(), &json!({ "kitsu_id": "1" }))).await;
    assert_eq!(
        the_row(&seated.state, &card()).kitsu_id.as_deref(),
        Some("1")
    );

    // The session's next play is settled when it answers.
    let next = played(&app, &guessed(&card(), &json!({ "episode": "2" }))).await;
    assert_eq!(next["guess_settle"], json!({ "state": "settled" }));
    assert_eq!(next["own_listing"], true);
}

#[tokio::test]
async fn a_listing_the_settling_source_remembers_settles_the_guess_without_a_read() {
    let kitsu = kitsu().await;
    let seated = seated(&kitsu, true, &Holding::everything());
    card_row(&seated.state, &card(), "Show 1", None);
    // A card's check taught the source the listing it picks for show 1.
    checked(&seated.state).await;
    let searched = seated.table.searched().len();
    let app = test_router(Arc::clone(&seated.state));

    let answer = played(&app, &guessed(&card(), &json!({}))).await;
    assert_eq!(answer["guess_settle"], json!({ "state": "settled" }));
    assert_eq!(answer["own_listing"], true);
    assert_eq!(
        seated.table.searched().len(),
        searched,
        "nothing read again"
    );
    // A guess settled as the play answers is the show's: the resolve
    // records it on the card's row.
    assert_eq!(
        the_row(&seated.state, &card()).kitsu_id.as_deref(),
        Some("1")
    );
}

/// Teach the settling source the listing it picks for show 1, as a
/// card's check does.
async fn checked(state: &AppState) {
    let check: crate::commands::availability::AvailabilityArgs =
        serde_json::from_value(json!({ "title": "Show 1", "mode": "sub", "kitsu_id": "1" }))
            .expect("args");
    crate::commands::availability::check_availability(state, &check)
        .await
        .expect("checked");
}

#[tokio::test]
async fn a_prefetch_beside_a_running_read_follows_its_ticket_and_starts_none() {
    let kitsu = kitsu().await;
    let (hold, gate) = crate::held::gate();
    let seated = seated_with(&kitsu, true, &Holding::everything(), "Show 1", |table| {
        table.holding_searches(hold)
    });
    card_row(&seated.state, &card(), "Show 1", None);
    let app = test_router(Arc::clone(&seated.state));

    let answer = played(&app, &guessed(&card(), &json!({}))).await;
    let ticket = ticket_of(&answer);
    gate.asked().await;
    // The player warms the next episode while the read runs: the warm
    // follows the same read, so a session it opened settles with it.
    let warm = played(
        &app,
        &guessed(&card(), &json!({ "episode": "2", "prefetch": true })),
    )
    .await;
    assert_eq!(ticket_of(&warm), ticket);
    assert_eq!(seated.table.searched().len(), 1, "no second read");
    gate.release();
    assert!(ended(ticket).await);

    // Once it landed, a warm is settled when it answers.
    let after = played(
        &app,
        &guessed(&card(), &json!({ "episode": "2", "prefetch": true })),
    )
    .await;
    assert_eq!(after["guess_settle"], json!({ "state": "settled" }));
    assert_eq!(after["own_listing"], true);
}

#[tokio::test]
async fn a_card_whose_row_is_gone_asks_reads_nothing_and_records_nothing() {
    let kitsu = kitsu().await;
    let seated = seated(&kitsu, true, &Holding::everything());
    let app = test_router(Arc::clone(&seated.state));

    let answer = played(&app, &guessed(&card(), &json!({}))).await;
    assert_eq!(answer["guess_settle"], json!({ "state": "ask" }));
    assert_eq!(seated.table.asked(), []);
    marked(&app, &guessed(&card(), &json!({}))).await;
    assert_eq!(history(&seated.state), []);
}

#[tokio::test]
async fn with_no_ticket_to_be_had_the_guess_asks_and_nothing_is_read() {
    let kitsu = kitsu().await;
    let seated = seated(&kitsu, true, &Holding::everything());
    card_row(&seated.state, &card(), "Show 1", None);
    let app = test_router(Arc::clone(&seated.state));

    let _full = crate::commands::held_fill::work::none_to_be_had();
    let answer = played(&app, &guessed(&card(), &json!({}))).await;
    assert_eq!(answer["guess_settle"], json!({ "state": "ask" }));
    assert_eq!(seated.table.asked(), []);
}

#[tokio::test]
async fn a_wrong_guess_plays_the_guessed_show_and_asks_until_the_viewer_says_no() {
    let kitsu = kitsu().await;
    let seated = seated(&kitsu, true, &Holding::everything());
    // The card's row is another listing than the one the source picks
    // for the guessed show.
    let row = listed("another-show-9");
    card_row(&seated.state, &row, "Another Show", None);
    let app = test_router(Arc::clone(&seated.state));

    let answer = played(&app, &guessed(&row, &json!({}))).await;
    assert!(!ended(ticket_of(&answer)).await, "the guess did not settle");
    // The guessed show plays, from the first source asked by number.
    assert!(answer["media_url"].as_str().is_some());
    assert!(seated.sites[0].asked().contains(&(1, 1)));
    marked(&app, &guessed(&row, &json!({}))).await;
    let recorded = the_row(&seated.state, &row);
    assert_eq!(recorded.kitsu_id, None);
    assert_eq!(recorded.title, "Another Show");

    // Its next episode plays the guessed show again, asking at once.
    let next = played(&app, &guessed(&row, &json!({ "episode": "2" }))).await;
    assert_eq!(next["guess_settle"], json!({ "state": "ask" }));
    assert!(next.get("own_listing").is_none(), "{next}");
    assert!(seated.sites[0].asked().contains(&(1, 2)));
    assert_eq!(the_row(&seated.state, &row).kitsu_id, None);
}

#[tokio::test]
async fn with_the_settling_source_switched_off_the_guess_asks_at_once_and_nothing_is_read() {
    let kitsu = kitsu().await;
    let seated = seated(&kitsu, true, &Holding::everything());
    let config = crate::config::Config {
        sources_off: vec![settler().label().to_string()],
        ..crate::config::Config::default()
    };
    crate::config::write_config(&seated.state.config_path, &config).expect("settings");
    card_row(&seated.state, &card(), "Show 1", None);
    let app = test_router(Arc::clone(&seated.state));

    let answer = played(&app, &guessed(&card(), &json!({}))).await;
    assert_eq!(answer["guess_settle"], json!({ "state": "ask" }));
    assert!(seated.sites[0].asked().contains(&(1, 1)));
    assert_eq!(seated.table.asked(), []);
}

#[tokio::test]
async fn with_the_settling_source_down_and_remembering_nothing_the_guess_asks_at_once() {
    let kitsu = kitsu().await;
    let seated = seated(&kitsu, true, &Holding::everything());
    health::record(
        &seated.state.cache_pool,
        settler(),
        Outcome::Failed(Failure::AtOnce),
        crate::sources::facts::now(),
    );
    card_row(&seated.state, &card(), "Show 1", None);
    let app = test_router(Arc::clone(&seated.state));

    let answer = played(&app, &guessed(&card(), &json!({}))).await;
    assert_eq!(answer["guess_settle"], json!({ "state": "ask" }));
    assert_eq!(seated.table.asked(), []);
}

/// The quiet settle runs beside the play and nobody waits on it: the
/// settling source's site failing it rests nothing, and the guess is
/// left to ask.
#[tokio::test]
async fn a_settle_its_site_does_not_answer_rests_nothing_and_settles_nothing() {
    let kitsu = kitsu().await;
    let seated = seated_with(&kitsu, true, &Holding::everything(), "Show 1", |table| {
        table
            .no_hits()
            .search_default(crate::scraper::table_provider::Answer::fails(|| {
                crate::error::AniError::Network
            }))
    });
    card_row(&seated.state, &card(), "Show 1", None);
    let app = test_router(Arc::clone(&seated.state));

    let answer = played(&app, &guessed(&card(), &json!({}))).await;
    assert!(seated.sites[0].asked().contains(&(1, 1)));
    assert!(
        !ended(ticket_of(&answer)).await,
        "nothing settled the guess"
    );
    assert!(
        !seated.table.searched().is_empty(),
        "the settle never asked"
    );
    assert_eq!(
        health::kept(&seated.state.cache_pool, settler()),
        health::Health::default()
    );
}

/// A settle its site answers still counts as the site answering.
#[tokio::test]
async fn a_settle_its_site_answers_clears_the_settling_sources_misses() {
    let kitsu = kitsu().await;
    let (hold, gate) = crate::held::gate();
    let seated = seated_with(&kitsu, true, &Holding::everything(), "Show 1", |table| {
        table.holding_searches(hold)
    });
    health::record(
        &seated.state.cache_pool,
        settler(),
        Outcome::Failed(Failure::InARow),
        crate::sources::facts::now(),
    );
    card_row(&seated.state, &card(), "Show 1", None);
    let app = test_router(Arc::clone(&seated.state));

    let answer = played(&app, &guessed(&card(), &json!({}))).await;
    let ticket = ticket_of(&answer);
    gate.asked().await;
    gate.release();
    assert!(ended(ticket).await, "the listing picked is the row's own");
    assert!(matches!(
        health::kept(&seated.state.cache_pool, settler()),
        health::Health::Up { misses: 0, .. }
    ));
}

#[tokio::test]
async fn a_card_whose_row_records_another_show_asks_and_reads_nothing() {
    let kitsu = kitsu().await;
    let seated = seated(&kitsu, true, &Holding::everything());
    card_row(&seated.state, &card(), "Show 1", Some("99"));
    let app = test_router(Arc::clone(&seated.state));

    let answer = played(&app, &guessed(&card(), &json!({}))).await;
    assert_eq!(answer["guess_settle"], json!({ "state": "ask" }));
    assert_eq!(seated.table.asked(), []);
    assert_eq!(
        the_row(&seated.state, &card()).kitsu_id.as_deref(),
        Some("99")
    );
}

#[tokio::test]
async fn a_guessed_cards_prefetch_reads_nothing_and_writes_nothing() {
    let kitsu = kitsu().await;
    let seated = seated(&kitsu, true, &Holding::everything());
    card_row(&seated.state, &card(), "Show 1", None);
    let before = history(&seated.state);
    let app = test_router(Arc::clone(&seated.state));

    let answer = played(
        &app,
        &guessed(&card(), &json!({ "episode": "2", "prefetch": true })),
    )
    .await;
    assert_eq!(answer["guess_settle"], json!({ "state": "ask" }));
    assert_eq!(seated.table.asked(), []);
    assert_eq!(history(&seated.state), before);
}

#[tokio::test]
async fn a_session_linked_to_another_show_keeps_streaming_the_show_it_plays() {
    let kitsu = kitsu().await;
    let seated = seated(&kitsu, true, &Holding::everything());
    // Another show was picked for the card from the session: the row
    // records it, and the session's plays name it as their guess while
    // what plays stays show 1.
    card_row(&seated.state, &card(), "Show 1", Some("2"));
    let app = test_router(Arc::clone(&seated.state));

    let answer = played(
        &app,
        &guessed(
            &card(),
            &json!({ "guess_id": "2", "shown_id": "1", "episode": "2" }),
        ),
    )
    .await;
    assert!(seated.sites[0].asked().contains(&(1, 2)));
    assert_eq!(answer["guess_settle"], json!({ "state": "ask" }));
    assert_eq!(
        the_row(&seated.state, &card()).kitsu_id.as_deref(),
        Some("2")
    );
}

#[cfg(unix)]
#[tokio::test]
async fn a_guessed_cards_external_play_records_its_watch_on_the_cards_own_row() {
    use std::os::unix::fs::PermissionsExt;
    let kitsu = kitsu().await;
    let seated = seated(&kitsu, true, &Holding::everything());
    let dir = tempfile::tempdir().expect("dir");
    let argv = dir.path().join("argv");
    let player = dir.path().join("player");
    std::fs::write(
        &player,
        format!(
            "#!/bin/sh\n{}\n",
            crate::stub_file::publish(&argv, "printf '%s\\n' \"$@\"")
        ),
    )
    .expect("a player");
    std::fs::set_permissions(&player, std::fs::Permissions::from_mode(0o755)).expect("chmod");
    let config = crate::config::Config {
        external_player: player.display().to_string(),
        ..crate::config::Config::default()
    };
    crate::config::write_config(&seated.state.config_path, &config).expect("settings");
    card_row(&seated.state, &card(), "The Row's Own Title", None);
    let app = test_router(Arc::clone(&seated.state));

    let body = guessed(&card(), &json!({ "episode": "2" }));
    let opened = send(&app, "POST", "/api/play/external", Some(&body)).await;
    assert_eq!(opened.status(), StatusCode::ACCEPTED);
    let handed = super::tests::handed(&argv).await;
    assert!(
        handed.contains("https://cdn.invalid/1/2/master.m3u8"),
        "{handed}"
    );
    let rows_now = history(&seated.state);
    assert_eq!(rows_now.len(), 1, "{rows_now:?}");
    assert_eq!(rows_now[0].id, card());
    assert_eq!(rows_now[0].ep_no, "2");
    assert_eq!(rows_now[0].title, "The Row's Own Title");
    assert_eq!(rows_now[0].kitsu_id, None);
    assert_ne!(rows_now[0].watched_at, Some(1_792_400_000_000));
    // No read was started for a hand-off: nobody holds its slip.
    assert_eq!(seated.table.asked(), []);
}

/// A stand-in hand-off binary at `dir`, writing what it is handed to
/// the returned file.
#[cfg(unix)]
fn stub_binary(dir: &std::path::Path, name: &str) -> (std::path::PathBuf, std::path::PathBuf) {
    use std::os::unix::fs::PermissionsExt;
    let argv = dir.join(format!("{name}-argv"));
    let binary = dir.join(name);
    std::fs::write(
        &binary,
        format!(
            "#!/bin/sh\n{}\n",
            crate::stub_file::publish(&argv, "printf '%s\\n' \"$@\"")
        ),
    )
    .expect("a binary");
    std::fs::set_permissions(&binary, std::fs::Permissions::from_mode(0o755)).expect("chmod");
    (binary, argv)
}

#[cfg(unix)]
#[tokio::test]
async fn a_settled_guess_handed_to_the_external_player_records_the_show() {
    let kitsu = kitsu().await;
    let seated = seated(&kitsu, true, &Holding::everything());
    let dir = tempfile::tempdir().expect("dir");
    let (player, argv) = stub_binary(dir.path(), "player");
    let config = crate::config::Config {
        external_player: player.display().to_string(),
        ..crate::config::Config::default()
    };
    crate::config::write_config(&seated.state.config_path, &config).expect("settings");
    card_row(&seated.state, &card(), "Show 1", None);
    checked(&seated.state).await;
    let app = test_router(Arc::clone(&seated.state));

    let body = guessed(&card(), &json!({ "episode": "2" }));
    let opened = send(&app, "POST", "/api/play/external", Some(&body)).await;
    assert_eq!(opened.status(), StatusCode::ACCEPTED);
    super::tests::handed(&argv).await;
    let row = the_row(&seated.state, &card());
    assert_eq!(row.ep_no, "2");
    assert_eq!(row.kitsu_id.as_deref(), Some("1"));
}

#[cfg(unix)]
#[tokio::test]
async fn a_guessed_cards_syncplay_records_its_watch_on_the_cards_own_row() {
    let kitsu = kitsu().await;
    let seated = seated(&kitsu, true, &Holding::everything());
    let dir = tempfile::tempdir().expect("dir");
    let (binary, argv) = stub_binary(dir.path(), "syncplay");
    let config = crate::config::Config {
        syncplay_binary: binary.display().to_string(),
        ..crate::config::Config::default()
    };
    crate::config::write_config(&seated.state.config_path, &config).expect("settings");
    card_row(&seated.state, &card(), "The Row's Own Title", None);
    let app = test_router(Arc::clone(&seated.state));

    let body = guessed(&card(), &json!({ "episode": "2" }));
    let opened = send(&app, "POST", "/api/play/syncplay", Some(&body)).await;
    assert_eq!(opened.status(), StatusCode::ACCEPTED);
    let handed = super::tests::handed(&argv).await;
    assert!(
        handed.contains("https://cdn.invalid/1/2/master.m3u8"),
        "{handed}"
    );
    let rows_now = history(&seated.state);
    assert_eq!(rows_now.len(), 1, "{rows_now:?}");
    assert_eq!(rows_now[0].id, card());
    assert_eq!(rows_now[0].ep_no, "2");
    assert_eq!(rows_now[0].kitsu_id, None);
    assert_ne!(rows_now[0].watched_at, Some(1_792_400_000_000));
    assert_eq!(seated.table.asked(), []);
}

/// What the page is told is known now of the guess that `row` was
/// written by show 1, once the read it followed ended unlanded.
async fn known_now(app: &Router, row: &str) -> Value {
    let body = json!({ "guess_row": row, "kitsu_id": "1" }).to_string();
    let told = told(send(app, "POST", "/api/play/guess-settle", Some(&body)).await).await;
    assert_eq!(told.status, StatusCode::OK, "{}", told.body);
    serde_json::from_str(&told.body).expect("a settle")
}

/// Switch the settling source off in the settings.
fn settler_off(state: &AppState) {
    let config = crate::config::Config {
        sources_off: vec![settler().label().to_string()],
        ..crate::config::Config::default()
    };
    crate::config::write_config(&state.config_path, &config).expect("settings");
}

#[tokio::test]
async fn a_read_that_ended_unlanded_is_answered_by_what_is_known_with_no_request() {
    let kitsu = kitsu().await;
    let seated = seated(&kitsu, true, &Holding::everything());
    card_row(&seated.state, &card(), "Show 1", None);
    let app = test_router(Arc::clone(&seated.state));

    // Nothing is known: the page asks.
    assert_eq!(known_now(&app, &card()).await, json!({ "state": "ask" }));
    assert_eq!(seated.table.asked(), [], "nothing was read");

    // The source remembers the row's listing (a read the page's ticket
    // no longer stands for landed): the guess is settled.
    checked(&seated.state).await;
    let searched = seated.table.searched().len();
    assert_eq!(
        known_now(&app, &card()).await,
        json!({ "state": "settled" })
    );
    assert_eq!(
        seated.table.searched().len(),
        searched,
        "nothing read again"
    );

    // Another listing is not the row's.
    let other = listed("another-show-9");
    card_row(&seated.state, &other, "Another Show", None);
    assert_eq!(known_now(&app, &other).await, json!({ "state": "ask" }));
}

#[tokio::test]
async fn what_is_known_of_a_guess_reads_the_row_and_hides_a_switched_off_memory() {
    let kitsu = kitsu().await;
    let seated = seated(&kitsu, true, &Holding::everything());
    card_row(&seated.state, &card(), "Show 1", None);
    checked(&seated.state).await;
    settler_off(&seated.state);
    let app = test_router(Arc::clone(&seated.state));

    // Switched off, the source's memory is hidden.
    assert_eq!(known_now(&app, &card()).await, json!({ "state": "ask" }));
    // A row that records the show settles it whatever the source says.
    card_row(&seated.state, &card(), "Show 1", Some("1"));
    assert_eq!(
        known_now(&app, &card()).await,
        json!({ "state": "settled" })
    );
    card_row(&seated.state, &card(), "Show 1", Some("99"));
    assert_eq!(known_now(&app, &card()).await, json!({ "state": "ask" }));
    // A row that is gone settles nothing.
    assert_eq!(
        known_now(&app, &listed("gone-3")).await,
        json!({ "state": "ask" })
    );
}

#[tokio::test]
async fn with_the_switch_off_nothing_is_known_of_a_guess() {
    let kitsu = kitsu().await;
    let seated = seated(&kitsu, false, &Holding::everything());
    card_row(&seated.state, &card(), "Show 1", Some("1"));
    let app = test_router(Arc::clone(&seated.state));
    assert_eq!(known_now(&app, &card()).await, json!({ "state": "ask" }));
}

#[tokio::test]
async fn with_the_settling_source_down_what_it_remembers_still_settles_the_guess() {
    let kitsu = kitsu().await;
    let seated = seated(&kitsu, true, &Holding::everything());
    card_row(&seated.state, &card(), "Show 1", None);
    checked(&seated.state).await;
    health::record(
        &seated.state.cache_pool,
        settler(),
        Outcome::Failed(Failure::AtOnce),
        crate::sources::facts::now(),
    );
    let searched = seated.table.searched().len();
    let app = test_router(Arc::clone(&seated.state));

    let answer = played(&app, &guessed(&card(), &json!({}))).await;
    assert_eq!(answer["guess_settle"], json!({ "state": "settled" }));
    assert_eq!(answer["own_listing"], true);
    assert_eq!(seated.table.searched().len(), searched, "nothing was read");
}

#[tokio::test]
async fn with_the_settling_source_switched_off_what_it_remembers_settles_nothing() {
    let kitsu = kitsu().await;
    let seated = seated(&kitsu, true, &Holding::everything());
    card_row(&seated.state, &card(), "Show 1", None);
    checked(&seated.state).await;
    settler_off(&seated.state);
    let searched = seated.table.searched().len();
    let app = test_router(Arc::clone(&seated.state));

    let answer = played(&app, &guessed(&card(), &json!({}))).await;
    assert_eq!(answer["guess_settle"], json!({ "state": "ask" }));
    assert!(answer.get("own_listing").is_none(), "{answer}");
    assert_eq!(seated.table.searched().len(), searched, "nothing was read");
}

/// Put the settling source down.
fn settler_down(state: &AppState) {
    health::record(
        &state.cache_pool,
        settler(),
        Outcome::Failed(Failure::AtOnce),
        crate::sources::facts::now(),
    );
}

#[tokio::test]
async fn with_the_settling_source_down_what_it_remembers_answers_what_is_known() {
    let kitsu = kitsu().await;
    let seated = seated(&kitsu, true, &Holding::everything());
    card_row(&seated.state, &card(), "Show 1", None);
    checked(&seated.state).await;
    settler_down(&seated.state);
    let searched = seated.table.searched().len();
    let app = test_router(Arc::clone(&seated.state));

    assert_eq!(
        known_now(&app, &card()).await,
        json!({ "state": "settled" })
    );
    assert_eq!(seated.table.searched().len(), searched, "nothing was read");
}

#[tokio::test]
async fn with_the_settling_source_down_a_remembered_listing_of_another_row_asks() {
    let kitsu = kitsu().await;
    let seated = seated(&kitsu, true, &Holding::everything());
    let other = listed("another-show-9");
    card_row(&seated.state, &other, "Another Show", None);
    checked(&seated.state).await;
    settler_down(&seated.state);
    let searched = seated.table.searched().len();
    let app = test_router(Arc::clone(&seated.state));

    let answer = played(&app, &guessed(&other, &json!({}))).await;
    assert_eq!(answer["guess_settle"], json!({ "state": "ask" }));
    assert_eq!(seated.table.searched().len(), searched, "nothing was read");
}

#[tokio::test]
async fn what_is_known_reads_the_shows_id_as_a_play_reads_it() {
    let kitsu = kitsu().await;
    let seated = seated(&kitsu, true, &Holding::everything());
    card_row(&seated.state, &card(), "Show 1", None);
    checked(&seated.state).await;
    let app = test_router(Arc::clone(&seated.state));

    let body = json!({ "guess_row": card(), "kitsu_id": " 1 " }).to_string();
    let told = told(send(&app, "POST", "/api/play/guess-settle", Some(&body)).await).await;
    assert_eq!(told.status, StatusCode::OK, "{}", told.body);
    let known: Value = serde_json::from_str(&told.body).expect("a settle");
    assert_eq!(known, json!({ "state": "settled" }));
}

/// The moment the row `row` was last watched.
fn watched_at(state: &AppState, row: &str) -> Option<i64> {
    the_row(state, row).watched_at
}

#[tokio::test]
async fn a_play_of_the_show_after_a_guessed_warm_leaves_the_cards_watch_on_the_card() {
    let kitsu = kitsu().await;
    let seated = seated(&kitsu, true, &Holding::everything());
    card_row(&seated.state, &card(), "Show 1", None);
    let app = test_router(Arc::clone(&seated.state));

    // The player warms the card's episode 2, then the show's own page
    // plays the same episode of the same show.
    played(
        &app,
        &guessed(&card(), &json!({ "episode": "2", "prefetch": true })),
    )
    .await;
    played(&app, &with(&json!({ "episode": "2" })).to_string()).await;
    let card_before = watched_at(&seated.state, &card());
    let show_before = watched_at(&seated.state, "kitsu:1");

    // The card's session marks its episode watched: the card's row is
    // stamped, not the show's.
    marked(&app, &guessed(&card(), &json!({ "episode": "2" }))).await;
    assert_ne!(watched_at(&seated.state, &card()), card_before);
    assert_eq!(watched_at(&seated.state, "kitsu:1"), show_before);
}

#[tokio::test]
async fn a_guessed_play_after_a_play_of_the_show_leaves_the_shows_watch_on_the_show() {
    let kitsu = kitsu().await;
    let seated = seated(&kitsu, true, &Holding::everything());
    card_row(&seated.state, &card(), "Show 1", None);
    let app = test_router(Arc::clone(&seated.state));

    played(&app, &with(&json!({ "episode": "2" })).to_string()).await;
    played(
        &app,
        &guessed(&card(), &json!({ "episode": "2", "prefetch": true })),
    )
    .await;
    let card_before = watched_at(&seated.state, &card());
    let show_before = watched_at(&seated.state, "kitsu:1");

    // The show's page marks its episode watched: the show's row is
    // stamped, not the card's.
    marked(&app, &with(&json!({ "episode": "2" })).to_string()).await;
    assert_ne!(watched_at(&seated.state, "kitsu:1"), show_before);
    assert_eq!(watched_at(&seated.state, &card()), card_before);
}

#[tokio::test]
async fn a_card_linked_while_its_play_resolved_is_answered_by_its_row_then() {
    use crate::commands::play_sources_guess::Guess;
    use crate::sources::registry::guess::Settle;

    let kitsu = kitsu().await;
    let seated = seated(&kitsu, true, &Holding::everything());
    card_row(&seated.state, &card(), "Show 1", None);
    // The source remembers the row's listing: the play started settled,
    // or a read it started landed while it resolved.
    checked(&seated.state).await;
    let row = card();
    let guess = Guess::named(&row, "1");
    assert_eq!(
        guess.answered(&seated.state, Settle::Settled),
        Settle::Settled
    );
    assert_eq!(
        guess.answered(&seated.state, Settle::Settling(4)),
        Settle::Settled
    );

    // The viewer linked the card to another show meanwhile: what the
    // play started with settles nothing.
    card_row(&seated.state, &card(), "Show 1", Some("99"));
    assert_eq!(guess.answered(&seated.state, Settle::Settled), Settle::Ask);
    assert_eq!(
        guess.answered(&seated.state, Settle::Settling(4)),
        Settle::Ask
    );

    // Linked to the guessed show, the guess stands.
    card_row(&seated.state, &card(), "Show 1", Some("1"));
    assert_eq!(
        guess.answered(&seated.state, Settle::Settling(4)),
        Settle::Settled
    );
}

#[tokio::test]
async fn a_card_whose_row_went_while_its_play_resolved_is_not_settled() {
    use crate::commands::play_sources_guess::Guess;
    use crate::sources::registry::guess::Settle;

    let kitsu = kitsu().await;
    let seated = seated(&kitsu, true, &Holding::everything());
    checked(&seated.state).await;
    let row = card();
    assert_eq!(
        Guess::named(&row, "1").answered(&seated.state, Settle::Settled),
        Settle::Ask
    );
}

#[tokio::test]
async fn home_marking_a_guess_that_landed_on_its_card_reads_the_cards_watch() {
    let kitsu = kitsu().await;
    let seated = seated(&kitsu, true, &Holding::everything());
    card_row(&seated.state, &card(), "Show 1", None);
    let app = test_router(Arc::clone(&seated.state));

    played(&app, &guessed(&card(), &json!({ "episode": "2" }))).await;
    let before = watched_at(&seated.state, &card());

    // Home marks a guess that landed on the card's own listing as the
    // show: the Kitsu id, the card's row, and no guess id.
    marked(
        &app,
        &guessed(
            &card(),
            &json!({ "episode": "2", "kitsu_id": "1", "guess_id": null }),
        ),
    )
    .await;
    assert_ne!(watched_at(&seated.state, &card()), before);
}

/// Put the history out of reach: its name becomes a link to a drive
/// that is not there ([`crate::kept_file`]).
fn history_out_of_reach(state: &AppState, away: &std::path::Path) {
    std::fs::remove_file(&state.history_path).expect("the history moves");
    crate::unreachable_cases::link_file(&away.join("history"), &state.history_path);
}

/// A history out of reach is not a row that records no show: what the
/// settling source remembers does not settle the guess, as a guessed
/// play's id is kept back when the row cannot be read
/// ([`crate::commands::guess_guard::guarded`]).
#[tokio::test]
async fn with_the_history_out_of_reach_nothing_settles_a_guess() {
    let kitsu = kitsu().await;
    let seated = seated(&kitsu, true, &Holding::everything());
    card_row(&seated.state, &card(), "Show 1", None);
    checked(&seated.state).await;
    let app = test_router(Arc::clone(&seated.state));
    assert_eq!(
        known_now(&app, &card()).await,
        json!({ "state": "settled" })
    );
    let away = tempfile::tempdir().expect("the drive");
    history_out_of_reach(&seated.state, away.path());
    assert_eq!(known_now(&app, &card()).await, json!({ "state": "ask" }));
}

/// A guessed play's watch with the history out of reach names no row,
/// so nothing records it, rather than a row read as not there.
#[tokio::test]
async fn with_the_history_out_of_reach_a_guess_names_no_row_to_record() {
    let kitsu = kitsu().await;
    let seated = seated(&kitsu, true, &Holding::everything());
    card_row(&seated.state, &card(), "Show 1", None);
    let row = card();
    let guess = crate::commands::play_sources_guess::Guess::named(&row, "1");
    assert_eq!(guess.watch(&seated.state, "2".into()).show_id, row);
    let away = tempfile::tempdir().expect("the drive");
    history_out_of_reach(&seated.state, away.path());
    let watch = guess.watch(&seated.state, "2".into());
    assert_eq!(watch.show_id, "");
    assert_eq!(watch.title, "");
}

/// The history at `path` unreadable while `work` runs: a folder in its
/// place, on every system. The rows come back after.
async fn unreadable_while<T>(
    path: &std::path::Path,
    work: impl std::future::Future<Output = T>,
) -> T {
    let kept = path.with_extension("kept");
    std::fs::rename(path, &kept).expect("the rows aside");
    std::fs::create_dir_all(path.join("inside")).expect("the folder");
    let out = work.await;
    std::fs::remove_dir_all(path).expect("the folder gone");
    std::fs::rename(&kept, path).expect("the rows back");
    out
}

#[tokio::test]
async fn a_card_whose_row_could_not_be_read_as_it_resolved_takes_the_watch_once_it_can() {
    // The card's row was there, but the history could not be read as
    // the play resolved, so its resolution row names no show. The watch
    // is not dropped: the mark finds the card's row as the history
    // holds it then.
    let kitsu = kitsu().await;
    let seated = seated(&kitsu, true, &Holding::everything());
    card_row(&seated.state, &card(), "Show 1", None);
    let app = test_router(Arc::clone(&seated.state));
    let path = seated.state.history_path.clone();
    unreadable_while(&path, played(&app, &guessed(&card(), &json!({})))).await;
    marked(&app, &guessed(&card(), &json!({}))).await;
    let rows = history(&seated.state);
    assert_eq!(rows.len(), 1, "{rows:?}");
    assert_eq!(rows[0].id, card());
    assert_eq!(rows[0].title, "Show 1");
    assert!(rows[0].watched_at > Some(1_792_400_000_000), "{rows:?}");
}

#[tokio::test]
async fn a_card_whose_row_cannot_be_read_at_its_mark_is_an_error() {
    let kitsu = kitsu().await;
    let seated = seated(&kitsu, true, &Holding::everything());
    card_row(&seated.state, &card(), "Show 1", None);
    let app = test_router(Arc::clone(&seated.state));
    let path = seated.state.history_path.clone();
    let asked = guessed(&card(), &json!({}));
    let marked = unreadable_while(&path, async {
        played(&app, &asked).await;
        let marked = send(&app, "POST", "/api/play/mark-watched", Some(&asked)).await;
        (marked.status(), told(marked).await.body)
    })
    .await;
    assert_eq!(marked.0, StatusCode::INTERNAL_SERVER_ERROR, "{}", marked.1);
    assert!(marked.1.contains("error.io.generic"), "{}", marked.1);
    let rows = history(&seated.state);
    assert_eq!(rows[0].watched_at, Some(1_792_400_000_000), "{rows:?}");
}

#[cfg(unix)]
#[tokio::test]
async fn a_guessed_cards_handoff_whose_row_could_not_be_read_hands_its_watch_back() {
    // The history could not be read while the handoff resolved and
    // recorded, so its watch names no show: the card's row is looked
    // for again when the watch is tried, and the watch goes onto it.
    let kitsu = kitsu().await;
    let seated = seated(&kitsu, true, &Holding::everything());
    let dir = tempfile::tempdir().expect("dir");
    let (binary, argv) = stub_binary(dir.path(), "syncplay");
    let config = crate::config::Config {
        syncplay_binary: binary.display().to_string(),
        ..crate::config::Config::default()
    };
    crate::config::write_config(&seated.state.config_path, &config).expect("settings");
    card_row(&seated.state, &card(), "The Row's Own Title", None);
    let app = test_router(Arc::clone(&seated.state));
    let path = seated.state.history_path.clone();

    let body = guessed(&card(), &json!({ "episode": "2" }));
    let opened = unreadable_while(&path, async {
        let opened = told(send(&app, "POST", "/api/play/syncplay", Some(&body)).await).await;
        super::tests::handed(&argv).await;
        opened
    })
    .await;
    assert_eq!(opened.status, StatusCode::ACCEPTED, "{}", opened.body);
    let answer: Value = serde_json::from_str(&opened.body).expect("an answer");
    let token = answer["unsaved_watch"]
        .as_str()
        .unwrap_or_else(|| panic!("the watch handed back: {answer}"))
        .to_owned();
    let saved = send(
        &app,
        "POST",
        &format!("/api/play/unsaved-watch/{token}"),
        None,
    )
    .await;
    assert_eq!(saved.status(), StatusCode::NO_CONTENT);
    let rows_now = history(&seated.state);
    assert_eq!(rows_now.len(), 1, "{rows_now:?}");
    assert_eq!(rows_now[0].id, card());
    assert_eq!(rows_now[0].title, "The Row's Own Title");
    assert_eq!(rows_now[0].ep_no, "2");
    assert_ne!(rows_now[0].watched_at, Some(1_792_400_000_000));
}
