//! A steps answer that rests on a kept row which lapses says to ask
//! again when it lapses, where the row lapsing changes the answer, and
//! only there: a row's lifetime running out is counted as no change of
//! what the steps route reads ([`crate::sources::kept_revision`]), so
//! the answer's own `recheck_in` is what brings the page back to it.

use super::*;

/// Kitsu's entry for show 1 as the show page keeps it, with `status`,
/// read for `secs` more seconds.
fn kept_entry_for(state: &AppState, status: &str, secs: u64) {
    let body = format!(r#"{{"id":"1","status":"{status}"}}"#);
    let key = crate::commands::kitsu::anime_detail_key("1");
    crate::cache::meta_cache_put(&state.cache_pool, &key, &body, secs).expect("kept");
}

/// AniList's schedule for show 1 as the app keeps it, naming `next` as
/// the next episode to air, read for `secs` more seconds.
fn airing_for(state: &AppState, next: Option<u32>, secs: u64) {
    let body = json!({ "aired": next.map(|n| n - 1), "next_episode": next }).to_string();
    let key = format!("{}1", crate::cache::families::AIRING);
    crate::cache::meta_cache_put(&state.cache_pool, &key, &body, secs).expect("kept");
}

/// Show 1 with no file holding two episodes kept.
async fn unjoined(kitsu: &wiremock::MockServer) -> crate::scratch::Scratch<Arc<AppState>> {
    let state = seated(kitsu, true);
    joins::forget(
        &state.cache_pool,
        &ShowScope::new(ORDER[0], "1", Audio::Sub),
        1,
    );
    state
}

/// The steps route's answer to a viewer playing 1 of 2.
async fn from_one(state: &Arc<AppState>) -> Value {
    let body =
        json!({ "asks": [{ "cap": 2, "playing": 1, "kitsu_id": "1", "mode": "sub" }] }).to_string();
    answered(&test_router(Arc::clone(state)), STEPS, &body).await["steps"][0].clone()
}

/// `answer`'s `recheck_in`, in seconds.
fn recheck(answer: &Value) -> Option<u64> {
    answer
        .get("recheck_in")
        .map(|r| r.as_u64().expect("seconds"))
}

/// A show Kitsu calls finished whose kept schedule names the hole as
/// the next episode to air is not held, so Next stays open on the hole.
/// When the schedule's row lapses, the show counts as finished with no
/// schedule kept, and Next closes there: the answer says to ask again
/// then, not never.
#[tokio::test]
async fn an_answer_a_lapsing_schedule_keeps_open_is_asked_again_when_it_lapses() {
    let kitsu = kitsu().await;
    let state = unjoined(&kitsu).await;
    kept_entry_for(&state, "finished", 3_600);
    airing_for(&state, Some(2), 120);
    holed(&state);
    let open = from_one(&state).await;
    assert_eq!(
        open["around"]["next"],
        json!({ "episode": 2.0, "open": true })
    );
    let lapse = recheck(&open);
    assert!(
        lapse.is_some_and(|secs| (1..=120).contains(&secs)),
        "{open}"
    );

    let key = format!("{}1", crate::cache::families::AIRING);
    crate::cache::meta_cache_delete(&state.cache_pool, &key).expect("lapsed");
    let closed = from_one(&state).await;
    assert_eq!(
        closed["around"]["next"],
        json!({ "episode": 2.0, "open": false })
    );
}

/// A hole closes Next for a show known to have finished. When the show
/// page's row lapses sooner than the hole's own minute, the show is no
/// longer known to have finished, and the answer says to ask again when
/// the row lapses.
#[tokio::test]
async fn an_answer_a_lapsing_status_keeps_shut_is_asked_again_when_it_lapses() {
    let kitsu = kitsu().await;
    let state = unjoined(&kitsu).await;
    kept_entry_for(&state, "finished", 20);
    holed(&state);
    let shut = from_one(&state).await;
    assert_eq!(
        shut["around"]["next"],
        json!({ "episode": 2.0, "open": false })
    );
    let lapse = recheck(&shut);
    assert!(lapse.is_some_and(|secs| (1..=20).contains(&secs)), "{shut}");
}

/// A row whose lapsing changes nothing the answer says asks for
/// nothing: a status that is not "finished" lapsing leaves a show not
/// known to have finished, a schedule naming no next episode lapsing
/// leaves the hold as it was, and a schedule that names one lapsing
/// changes nothing where no note would hold.
#[tokio::test]
async fn a_lapse_that_changes_nothing_asks_for_nothing() {
    let kitsu = kitsu().await;
    let current = unjoined(&kitsu).await;
    kept_entry_for(&current, "current", 20);
    holed(&current);
    let open = from_one(&current).await;
    assert_eq!(open["around"]["next"]["open"], json!(true));
    assert_eq!(recheck(&open), None, "{open}");

    let unscheduled = unjoined(&kitsu).await;
    kept_entry_for(&unscheduled, "finished", 3_600);
    airing_for(&unscheduled, None, 20);
    holed(&unscheduled);
    let shut = from_one(&unscheduled).await;
    assert_eq!(shut["around"]["next"]["open"], json!(false));
    assert_eq!(recheck(&shut), Some(u64::from(HOLE_RECHECK)), "{shut}");

    let unnoted = unjoined(&kitsu).await;
    kept_entry_for(&unnoted, "finished", 3_600);
    airing_for(&unnoted, Some(2), 120);
    let open = from_one(&unnoted).await;
    assert_eq!(open["around"]["next"]["open"], json!(true));
    assert_eq!(recheck(&open), None, "{open}");
}

/// How long an answer a hole closed holds.
const HOLE_RECHECK: u32 = crate::offer::steps_joined::HOLE_RECHECK_SECS;

/// The steps route's answers from the extra 1.5 beside the file of 1
/// and 2, back from 3, and Continue after 1.5.
async fn into_the_file_answers(state: &Arc<AppState>) -> Value {
    let body = json!({ "asks": [
        { "cap": 3, "extras": ["1.5"], "playing": 1.5, "kitsu_id": "1", "mode": "sub" },
        { "cap": 3, "extras": ["1.5"], "playing": 3, "kitsu_id": "1", "mode": "sub" },
        { "cap": 3, "extras": ["1.5"], "last_watched": 1.5, "kitsu_id": "1", "mode": "sub" }
    ]})
    .to_string();
    answered(&test_router(Arc::clone(state)), STEPS, &body).await["steps"].clone()
}

/// Every note row kept, read for `secs` more seconds.
fn notes_for(state: &AppState, secs: u64) {
    rows_for(state, crate::cache::families::SOURCE_NOTE, secs);
}

/// Every row under `prefix`, read for `secs` more seconds.
fn rows_for(state: &AppState, prefix: &str, secs: u64) {
    for (key, body) in
        crate::cache::meta_cache_entries_prefix(&state.cache_pool, prefix).expect("the notes")
    {
        crate::cache::meta_cache_put(&state.cache_pool, &key, &body, secs).expect("a row");
    }
}

/// What the steps read of a source's notes lapses too. A note that it
/// has nothing at 2 answers for an hour from when it was noted: while
/// it does, the source that found its file at 1 holding 1 alone holds
/// nothing at 2, and Next from 1.5 goes past the file; once it lapses,
/// it goes to 2. And a length measured at 2 near Kitsu's is read only
/// while its row is: Next from 1.5 goes to 2 on it, and past the file
/// once the row lapses. Each answer says to ask again then.
#[tokio::test]
async fn an_answer_resting_on_a_lapsing_note_is_asked_again_when_it_lapses() {
    let kitsu = kitsu().await;
    let other = ORDER[1];
    let scope = ShowScope::new(other, "1", Audio::Sub);
    let noted = seated(&kitsu, true);
    kept_entry_for(&noted, "finished", 3_600);
    joins::note_alone(&noted.cache_pool, &scope, 1);
    let hour = crate::sources::notes::NOT_THERE_SECS;
    crate::sources::notes::note_not_there_at(
        &noted.cache_pool,
        &scope,
        "m1",
        2,
        crate::sources::facts::now() - (hour - 10),
    );
    let past = into_the_file_answers(&noted).await;
    assert_eq!(past[0]["around"]["next"]["episode"].as_f64(), Some(3.0));
    let lapse = recheck(&past[0]);
    assert!(lapse.is_some_and(|secs| (1..=10).contains(&secs)), "{past}");

    let measured = seated(&kitsu, true);
    kitsu_lengths_at_hand(&measured);
    measured_two(&measured, other, Audio::Sub, 24.0 * 60.0);
    notes_for(&measured, 30);
    let onto = into_the_file_answers(&measured).await;
    assert_eq!(onto[0]["around"]["next"]["episode"].as_f64(), Some(2.0));
    let lapse = recheck(&onto[0]);
    assert!(lapse.is_some_and(|secs| (1..=30).contains(&secs)), "{onto}");
}

/// A file kept as holding two episodes is read only while its row is:
/// Continue opens the file of 1 and 2 where 2 begins, and opens 2 once
/// the row lapses. The answer says to ask again then.
#[tokio::test]
async fn an_answer_resting_on_a_lapsing_joined_file_is_asked_again_when_it_lapses() {
    let kitsu = kitsu().await;
    let state = seated(&kitsu, true);
    rows_for(&state, crate::cache::families::SOURCE_JOINED, 30);
    let body = json!({ "asks": [
        { "cap": 2, "last_watched": 2, "left_part_way": true, "kitsu_id": "1", "mode": "sub" }
    ]})
    .to_string();
    let answer = answered(&test_router(Arc::clone(&state)), STEPS, &body).await["steps"][0].clone();
    assert_eq!(answer["resume"]["episode"].as_f64(), Some(1.0));
    assert_eq!(answer["resume_at"], json!(1440));
    let lapse = recheck(&answer);
    assert!(
        lapse.is_some_and(|secs| (1..=30).contains(&secs)),
        "{answer}"
    );
}

/// That a source's long file at 1 holds 1 alone, as it said it has 2
/// beside it, is read only while its row is: Next from 1.5 goes to 2
/// on its own, and past the file once the row lapses. The answer says
/// to ask again then.
#[tokio::test]
async fn an_answer_resting_on_a_lapsing_file_held_alone_is_asked_again_when_it_lapses() {
    let kitsu = kitsu().await;
    let state = seated(&kitsu, true);
    let scope = ShowScope::new(ORDER[1], "1", Audio::Sub);
    joins::note_alone(&state.cache_pool, &scope, 1);
    let prefix = crate::cache::families::SOURCE_JOINED;
    for (key, body) in
        crate::cache::meta_cache_entries_prefix(&state.cache_pool, prefix).expect("the rows")
    {
        if key.contains("alone") {
            crate::cache::meta_cache_put(&state.cache_pool, &key, &body, 30).expect("a row");
        }
    }
    let onto = into_the_file_answers(&state).await;
    assert_eq!(onto[0]["around"]["next"]["episode"].as_f64(), Some(2.0));
    let lapse = recheck(&onto[0]);
    assert!(lapse.is_some_and(|secs| (1..=30).contains(&secs)), "{onto}");
}

/// Kitsu's length of an episode is read from the pages of its episodes
/// the app keeps, while the page's row is: a source's file at 2
/// measured near Kitsu's length of 2 holds 2 alone, and Next from 1.5
/// goes to it, and past the file once the page lapses and Kitsu's
/// length is no longer at hand. The answer says to ask again then.
#[tokio::test]
async fn an_answer_resting_on_a_lapsing_page_of_kitsus_episodes_is_asked_again_when_it_lapses() {
    let kitsu = kitsu().await;
    let state = seated(&kitsu, true);
    kitsu_lengths_at_hand(&state);
    measured_two(&state, ORDER[1], Audio::Sub, 24.0 * 60.0);
    rows_for(&state, crate::cache::families::KITSU_EPISODES, 30);
    let onto = into_the_file_answers(&state).await;
    assert_eq!(onto[0]["around"]["next"]["episode"].as_f64(), Some(2.0));
    let lapse = recheck(&onto[0]);
    assert!(lapse.is_some_and(|secs| (1..=30).contains(&secs)), "{onto}");
}
