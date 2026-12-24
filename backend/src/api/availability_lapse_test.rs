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
