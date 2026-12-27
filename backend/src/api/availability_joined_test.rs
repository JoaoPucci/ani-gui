//! A show whose first file holds its first two episodes, as a source
//! asked by number keeps it: what the check tells the page of it, and
//! where the steps route sends the viewer across it, in each mode.

use std::sync::Arc;

use serde_json::{json, Value};

use super::by_number_tests::seated_with;
use super::tests::{answered, kitsu, rows, ASKED};
use crate::api::test_router;
use crate::app::AppState;
use crate::scraper::table_provider::TableProvider;
use crate::sources::facts::ShowScope;
use crate::sources::joins::{self, Join};
use crate::sources::registry::ORDER;
use crate::sources::Audio;

const STEPS: &str = "/api/availability/steps";

fn seated(kitsu: &wiremock::MockServer, on: bool) -> crate::scratch::Scratch<Arc<AppState>> {
    seated_off(kitsu, on, &[])
}

/// [`seated`], with the sources `off` switched off.
fn seated_off(
    kitsu: &wiremock::MockServer,
    on: bool,
    off: &[crate::sources::SourceId],
) -> crate::scratch::Scratch<Arc<AppState>> {
    let table = TableProvider::one_show(
        "Show 1",
        ("show-1-7", "Show 1"),
        &[(7001, 1), (7002, 2)],
        &[7001, 7002],
        "https://cdn.invalid/show-1/master.m3u8",
    );
    let (state, _, _) = seated_with(kitsu, on, off, &[1, 2], table);
    joins::record(
        &state.cache_pool,
        &ShowScope::new(ORDER[0], "1", Audio::Sub),
        Join {
            first: 1,
            last: 2,
            secs: 2_868,
            split: 1_440,
        },
    );
    state
}

/// The steps route's answers to a playing ask at 1, a Continue ask
/// with episode 2 left part-way, and the first again with no show, or
/// in the dub.
async fn steps_of(state: &Arc<AppState>) -> Value {
    let body = json!({ "asks": [
        { "cap": 2, "playing": 1, "kitsu_id": "1", "mode": "sub" },
        { "cap": 2, "last_watched": 2, "left_part_way": true, "kitsu_id": "1", "mode": "sub" },
        { "cap": 2, "playing": 1 },
        { "cap": 2, "playing": 1, "kitsu_id": "1", "mode": "dub" }
    ]})
    .to_string();
    answered(&test_router(Arc::clone(state)), STEPS, &body).await["steps"].clone()
}

#[tokio::test]
async fn the_check_tells_the_page_which_files_hold_two_episodes() {
    let kitsu = kitsu().await;
    let state = seated(&kitsu, true);
    let answer = answered(&test_router(Arc::clone(&state)), "/api/availability", ASKED).await;
    assert_eq!(
        answer["joined"],
        json!([{ "first": 1, "last": 2, "secs": 2868 }]),
        "{answer}"
    );
}

#[tokio::test]
async fn with_the_switch_off_the_check_says_nothing_of_them() {
    let kitsu = kitsu().await;
    let state = seated(&kitsu, false);
    let answer = answered(&test_router(Arc::clone(&state)), "/api/availability", ASKED).await;
    assert!(answer.get("joined").is_none(), "{answer}");
}

#[tokio::test]
async fn continue_opens_the_file_where_two_begins_and_next_goes_as_far_as_the_play_said() {
    let kitsu = kitsu().await;
    let state = seated(&kitsu, true);
    let steps = steps_of(&state).await;
    // The play said nothing of its file, which may hold 1 alone: on
    // to 2, whatever file the source keeps.
    assert_eq!(steps[0]["around"]["next"]["episode"].as_f64(), Some(2.0));
    assert_eq!(steps[0]["around"]["next"]["open"], json!(true));
    assert_eq!(steps[1]["resume"]["episode"].as_f64(), Some(1.0));
    assert_eq!(steps[1]["resume_at"], json!(1440));
    // No show named, or the other audio: the plain answer.
    for plain in [&steps[2], &steps[3]] {
        assert_eq!(plain["around"]["next"]["episode"].as_f64(), Some(2.0));
        assert!(plain.get("resume_at").is_none());
    }
}

/// From the extra 1.5, which is a file of its own beside the file of 1
/// and 2, Next, auto-play and Continue after it go past the file to 3
/// with the switch on: from an episode no kept file holds, a step does
/// not land inside one, as Back from 3 goes onto it. With it off, 2.
#[tokio::test]
async fn from_an_extra_beside_the_file_the_steps_go_past_it() {
    let kitsu = kitsu().await;
    let body = json!({ "asks": [
        { "cap": 3, "extras": ["1.5"], "playing": 1.5, "kitsu_id": "1", "mode": "sub" },
        { "cap": 3, "extras": ["1.5"], "last_watched": 1.5, "kitsu_id": "1", "mode": "sub" }
    ]})
    .to_string();
    for (on, past) in [(true, 3.0), (false, 2.0)] {
        let state = seated(&kitsu, on);
        let steps = answered(&test_router(Arc::clone(&state)), STEPS, &body).await["steps"].clone();
        assert_eq!(
            steps[0]["around"]["next"],
            json!({ "episode": past, "open": true }),
            "switch on: {on}"
        );
        assert_eq!(
            steps[0]["around"]["previous"]["episode"].as_f64(),
            Some(1.0)
        );
        assert_eq!(
            steps[1]["resume"]["episode"].as_f64(),
            Some(past),
            "switch on: {on}"
        );
        assert!(steps[1].get("resume_at").is_none());
    }
}

/// Every source noting it has nothing for episode 2 of show 1, in the
/// subtitled audio.
fn holed(state: &AppState) {
    for &id in ORDER {
        crate::sources::notes::note_not_there_at(
            &state.cache_pool,
            &ShowScope::new(id, "1", Audio::Sub),
            "m1",
            2,
            crate::sources::facts::now(),
        );
    }
}

/// Kitsu's entry for show 1 as the app keeps it, with `status`: what
/// the steps route, which reads no catalogue, goes by.
fn kept_entry(state: &AppState, status: &str) {
    let body = format!(r#"{{"id":"1","status":"{status}"}}"#);
    let key = crate::commands::kitsu::anime_detail_key("1");
    crate::cache::meta_cache_put(&state.cache_pool, &key, &body, 3_600).expect("kept");
}

#[tokio::test]
async fn a_hole_every_source_noted_stops_next_there() {
    let kitsu = kitsu().await;
    let state = seated(&kitsu, true);
    kept_entry(&state, "finished");
    joins::forget(
        &state.cache_pool,
        &ShowScope::new(ORDER[0], "1", Audio::Sub),
        1,
    );
    let body =
        json!({ "asks": [{ "cap": 2, "playing": 1, "kitsu_id": "1", "mode": "sub" }] }).to_string();
    let router = test_router(Arc::clone(&state));
    let open = answered(&router, STEPS, &body).await;
    assert_eq!(
        open["steps"][0]["around"]["next"],
        json!({ "episode": 2.0, "open": true })
    );
    assert!(open["steps"][0].get("next_held").is_none(), "{open}");
    holed(&state);
    let stopped = answered(&router, STEPS, &body).await;
    assert_eq!(
        stopped["steps"][0]["around"]["next"],
        json!({ "episode": 2.0, "open": false })
    );
    // It says the step on is held there, as the player names it.
    assert_eq!(stopped["steps"][0]["next_held"], json!(true));
}

#[tokio::test]
async fn a_hole_one_source_has_not_noted_is_not_one() {
    let kitsu = kitsu().await;
    let state = seated(&kitsu, true);
    joins::forget(
        &state.cache_pool,
        &ShowScope::new(ORDER[0], "1", Audio::Sub),
        1,
    );
    holed(&state);
    crate::sources::notes::note_there_at(
        &state.cache_pool,
        &ShowScope::new(ORDER[2], "1", Audio::Sub),
        "m1",
        2,
    );
    let body =
        json!({ "asks": [{ "cap": 2, "playing": 1, "kitsu_id": "1", "mode": "sub" }] }).to_string();
    let answer = answered(&test_router(Arc::clone(&state)), STEPS, &body).await;
    assert_eq!(answer["steps"][0]["around"]["next"]["open"], json!(true));
}

#[tokio::test]
async fn with_the_switch_off_the_steps_are_the_plain_steps_and_nothing_is_written() {
    let kitsu = kitsu().await;
    let state = seated(&kitsu, false);
    holed(&state);
    let before = rows(&state);
    let steps = steps_of(&state).await;
    assert_eq!(steps[0], steps[2], "the show's fields change nothing");
    assert_eq!(steps[0]["around"]["next"]["episode"].as_f64(), Some(2.0));
    assert_eq!(steps[1]["resume"]["episode"].as_f64(), Some(2.0));
    assert!(steps[1].get("resume_at").is_none());
    assert!(steps[0].get("next_held").is_none(), "{}", steps[0]);
    assert_eq!(rows(&state), before);
}

/// What the sources keep of a show's files, the files holding two
/// episodes and the holes, is its numbered copy's: the walk notes and
/// joins only that copy's file. A page playing another copy, or one
/// the backend cannot read, steps as without them, so Continue in an
/// uncensored copy of separate episodes goes back to 2, not into 1's
/// file, Previous from 3 is 2, and a hole the numbered copy has does
/// not stop Next. A page naming the standard copy, or none (which a
/// play through the sources plays as the numbered copy), steps across
/// them.
#[tokio::test]
async fn the_kept_files_and_holes_are_the_numbered_copys_alone() {
    let kitsu = kitsu().await;
    let state = seated(&kitsu, true);
    let router = test_router(Arc::clone(&state));
    let named = |mut ask: Value, version: Option<&str>| {
        if let Some(version) = version {
            ask["version"] = json!(version);
        }
        ask
    };
    let asks = |version: Option<&str>| {
        json!({ "asks": [
            named(json!({ "cap": 3, "last_watched": 2, "left_part_way": true, "kitsu_id": "1", "mode": "sub" }), version),
            named(json!({ "cap": 3, "playing": 3, "kitsu_id": "1", "mode": "sub" }), version),
        ]})
        .to_string()
    };
    for numbered in [None, Some("standard")] {
        let steps = answered(&router, STEPS, &asks(numbered)).await["steps"].clone();
        assert_eq!(
            steps[0]["resume"]["episode"].as_f64(),
            Some(1.0),
            "{numbered:?}"
        );
        assert_eq!(steps[0]["resume_at"], json!(1440), "{numbered:?}");
        assert_eq!(
            steps[1]["around"]["previous"]["episode"].as_f64(),
            Some(1.0),
            "{numbered:?}"
        );
    }
    for other in ["uncensored", "a copy not known"] {
        let steps = answered(&router, STEPS, &asks(Some(other))).await["steps"].clone();
        assert_eq!(steps[0]["resume"]["episode"].as_f64(), Some(2.0), "{other}");
        assert!(steps[0].get("resume_at").is_none(), "{other}");
        assert_eq!(
            steps[1]["around"]["previous"]["episode"].as_f64(),
            Some(2.0),
            "{other}"
        );
    }
    joins::forget(
        &state.cache_pool,
        &ShowScope::new(ORDER[0], "1", Audio::Sub),
        1,
    );
    kept_entry(&state, "finished");
    holed(&state);
    let next = |version: Option<&str>| {
        json!({ "asks": [named(json!({ "cap": 2, "playing": 1, "kitsu_id": "1", "mode": "sub" }), version)] })
            .to_string()
    };
    for numbered in [None, Some("standard")] {
        let steps = answered(&router, STEPS, &next(numbered)).await["steps"].clone();
        assert_eq!(
            steps[0]["around"]["next"],
            json!({ "episode": 2.0, "open": false })
        );
    }
    for other in ["uncensored", "a copy not known"] {
        let steps = answered(&router, STEPS, &next(Some(other))).await["steps"].clone();
        assert_eq!(
            steps[0]["around"]["next"],
            json!({ "episode": 2.0, "open": true }),
            "{other}"
        );
        assert!(steps[0].get("recheck_in").is_none(), "{other}");
    }
}

/// The steps from the extra 1.5 and back from 3, and Continue after
/// 1.5, beside the file of 1 and 2: Next's episode, Previous's, and
/// Continue's.
async fn into_the_file(state: &Arc<AppState>, mode: &str) -> (f64, f64, f64) {
    let body = json!({ "asks": [
        { "cap": 3, "extras": ["1.5"], "playing": 1.5, "kitsu_id": "1", "mode": mode },
        { "cap": 3, "extras": ["1.5"], "playing": 3, "kitsu_id": "1", "mode": mode },
        { "cap": 3, "extras": ["1.5"], "last_watched": 1.5, "kitsu_id": "1", "mode": mode }
    ]})
    .to_string();
    let steps = answered(&test_router(Arc::clone(state)), STEPS, &body).await["steps"].clone();
    let at = |v: &Value| v.as_f64().expect("an episode");
    (
        at(&steps[0]["around"]["next"]["episode"]),
        at(&steps[1]["around"]["previous"]["episode"]),
        at(&steps[2]["resume"]["episode"]),
    )
}

/// Kitsu's pages for show 1, as the app keeps them: episodes 1 and 2
/// at 24 minutes each.
fn kitsu_lengths_at_hand(state: &AppState) {
    let page = json!([
        { "id": "11", "canonical_title": null, "season_number": 1, "number": 1,
          "relative_number": 1, "length": 24, "synopsis": null, "airdate": null,
          "thumbnail": null },
        { "id": "12", "canonical_title": null, "season_number": 1, "number": 2,
          "relative_number": 2, "length": 24, "synopsis": null, "airdate": null,
          "thumbnail": null }
    ]);
    crate::cache::meta_cache_put(
        &state.cache_pool,
        &format!("{}1:p1", crate::cache::families::KITSU_EPISODES),
        &page.to_string(),
        3600,
    )
    .expect("seed Kitsu's page");
}

/// `source`'s file for episode 2, measured at `secs` seconds, in `audio`.
fn measured_two(state: &AppState, source: crate::sources::SourceId, audio: Audio, secs: f64) {
    crate::sources::notes::note_length(
        &state.cache_pool,
        &crate::sources::notes::Spot {
            source,
            kitsu_id: "1".into(),
            audio,
            at: "m1".into(),
            episode: 2,
        },
        secs,
    );
}

/// A switched-on source known to hold 2 on its own, beside the file of
/// 1 and 2 another keeps: with the switch on, Next from 1.5, Back from
/// 3 and Continue after 1.5 go to 2, on its own. It is known so when
/// that source found its long file at 1 holding 1 alone and said it
/// has 2 beside it, or when its file at 2 was measured near Kitsu's
/// length of 2. With the switch off, 2, as ever.
#[tokio::test]
async fn a_source_known_to_hold_the_later_episode_alone_steps_onto_it() {
    let kitsu = kitsu().await;
    let other = ORDER[1];
    for on in [true, false] {
        let noted = seated(&kitsu, on);
        joins::note_alone(
            &noted.cache_pool,
            &ShowScope::new(other, "1", Audio::Sub),
            1,
        );
        assert_eq!(
            into_the_file(&noted, "sub").await,
            (2.0, 2.0, 2.0),
            "alone noted, switch on: {on}"
        );
        let measured = seated(&kitsu, on);
        kitsu_lengths_at_hand(&measured);
        measured_two(&measured, other, Audio::Sub, 24.0 * 60.0 + 30.0);
        assert_eq!(
            into_the_file(&measured, "sub").await,
            (2.0, 2.0, 2.0),
            "measured, switch on: {on}"
        );
    }
}

/// Nothing short of those two facts says a source holds 2 alone, and
/// the steps go past the file, to 3, and back onto it, at 1: a source
/// that lists 2 and was never measured, as the listing source here
/// does; a file at 2 measured far from Kitsu's length; one measured
/// with no Kitsu length at hand to judge it by; one measured in the
/// other audio; and a source switched off.
#[tokio::test]
async fn nothing_short_of_those_facts_holds_the_later_episode_alone() {
    let kitsu = kitsu().await;
    let other = ORDER[1];
    let past = (3.0, 1.0, 3.0);
    let listed = seated(&kitsu, true);
    assert_eq!(
        into_the_file(&listed, "sub").await,
        past,
        "listed, never measured"
    );
    let far = seated(&kitsu, true);
    kitsu_lengths_at_hand(&far);
    measured_two(&far, other, Audio::Sub, 2_868.0);
    assert_eq!(into_the_file(&far, "sub").await, past, "measured far off");
    let unjudged = seated(&kitsu, true);
    measured_two(&unjudged, other, Audio::Sub, 24.0 * 60.0);
    assert_eq!(
        into_the_file(&unjudged, "sub").await,
        past,
        "no Kitsu length"
    );
    let dubbed = seated(&kitsu, true);
    kitsu_lengths_at_hand(&dubbed);
    measured_two(&dubbed, other, Audio::Dub, 24.0 * 60.0);
    joins::note_alone(
        &dubbed.cache_pool,
        &ShowScope::new(other, "1", Audio::Dub),
        1,
    );
    assert_eq!(into_the_file(&dubbed, "sub").await, past, "the other audio");
    let off = seated_off(&kitsu, true, &[other]);
    kitsu_lengths_at_hand(&off);
    measured_two(&off, other, Audio::Sub, 24.0 * 60.0);
    joins::note_alone(&off.cache_pool, &ShowScope::new(other, "1", Audio::Sub), 1);
    assert_eq!(into_the_file(&off, "sub").await, past, "switched off");
}

#[tokio::test]
async fn a_hole_stops_no_next_of_a_show_not_known_to_have_finished() {
    // A site can list an episode just aired before its stream works:
    // on air, or with no status kept, Next stays open on a hole.
    for status in [Some("current"), Some("upcoming"), None] {
        let kitsu = kitsu().await;
        let state = seated(&kitsu, true);
        if let Some(status) = status {
            kept_entry(&state, status);
        }
        joins::forget(
            &state.cache_pool,
            &ShowScope::new(ORDER[0], "1", Audio::Sub),
            1,
        );
        let body = json!({ "asks": [{ "cap": 2, "playing": 1, "kitsu_id": "1", "mode": "sub" }] })
            .to_string();
        let router = test_router(Arc::clone(&state));
        holed(&state);
        let answered = answered(&router, STEPS, &body).await;
        assert_eq!(
            answered["steps"][0]["around"]["next"],
            json!({ "episode": 2.0, "open": true }),
            "{status:?}"
        );
    }
}

/// A fact that lapsed, or one a later note contradicts, says nothing:
/// the steps go past the file. The source that found its long file at
/// 1 holding 1 alone, and said it has 2, has since noted it has
/// nothing at 2, within the hour such a note answers for. And a length
/// noted at 2 whose row has outlived its lifetime, which no play reads
/// any longer, is not read either.
#[tokio::test]
async fn a_lapsed_or_contradicted_fact_holds_nothing_alone() {
    let kitsu = kitsu().await;
    let other = ORDER[1];
    let past = (3.0, 1.0, 3.0);
    let scope = ShowScope::new(other, "1", Audio::Sub);
    let gone = seated(&kitsu, true);
    kept_entry(&gone, "finished");
    joins::note_alone(&gone.cache_pool, &scope, 1);
    crate::sources::notes::note_not_there_at(
        &gone.cache_pool,
        &scope,
        "m1",
        2,
        crate::sources::facts::now(),
    );
    assert_eq!(
        into_the_file(&gone, "sub").await,
        past,
        "alone, then nothing at 2"
    );
    let lapsed = seated(&kitsu, true);
    kitsu_lengths_at_hand(&lapsed);
    measured_two(&lapsed, other, Audio::Sub, 24.0 * 60.0);
    let prefix = crate::cache::families::SOURCE_NOTE;
    for (key, body) in
        crate::cache::meta_cache_entries_prefix(&lapsed.cache_pool, prefix).expect("the notes")
    {
        crate::cache::meta_cache_put(&lapsed.cache_pool, &key, &body, 0).expect("a lapsed row");
    }
    assert_eq!(into_the_file(&lapsed, "sub").await, past, "a lapsed length");
}

/// The note that contradicts a source holding 2 alone holds nothing
/// for a show not known to have finished, as a hole's does not: on
/// air, or with no status kept, the steps go onto 2 on its own, and its
/// play asks that source again.
#[tokio::test]
async fn a_note_contradicts_nothing_alone_for_a_show_not_known_to_have_finished() {
    let kitsu = kitsu().await;
    let other = ORDER[1];
    let scope = ShowScope::new(other, "1", Audio::Sub);
    for status in [Some("current"), None] {
        let state = seated(&kitsu, true);
        if let Some(status) = status {
            kept_entry(&state, status);
        }
        joins::note_alone(&state.cache_pool, &scope, 1);
        crate::sources::notes::note_not_there_at(
            &state.cache_pool,
            &scope,
            "m1",
            2,
            crate::sources::facts::now(),
        );
        assert_eq!(
            into_the_file(&state, "sub").await,
            (2.0, 2.0, 2.0),
            "{status:?}"
        );
    }
}

#[path = "availability_lapse_test.rs"]
mod lapse;
