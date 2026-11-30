//! The positive row an ongoing show is written with expires at its
//! next airing, not a flat day later. Mounted by `#[path]` beside the
//! availability tests and borrowing their state builder.

use super::tests::cache_only_state;
use super::*;

fn now() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

fn positive(count: u32) -> AvailabilityResponse {
    AvailabilityResponse {
        available: true,
        episode_count: Some(count),
        extra_episodes: Vec::new(),
        episode_count_approximate: false,
        gate_refused: false,
        unsettled: None,
        provider: Some(crate::provider_set::ProviderSet::TEST_DEFAULT),
        versions: Vec::new(),
        extras_unread: false,
        extras_unreachable: false,
    }
}

fn seed_next_airing(state: &AppState, kitsu_id: &str, at: u64) {
    let body = format!(r#"{{"aired":7,"next_episode":8,"next_airing_at":{at},"upcoming":[]}}"#);
    crate::cache::meta_cache_put(
        &state.cache_pool,
        &format!("airing:v2:{kitsu_id}"),
        &body,
        3600,
    )
    .expect("seed airing row");
}

fn stored_ttl(state: &AppState, kitsu_id: &str) -> u64 {
    let conn = state.cache_pool.get().expect("conn");
    let ttl: i64 = conn
        .query_row(
            "SELECT ttl_seconds FROM meta_cache WHERE key = ?1",
            [cache_key(kitsu_id, "sub")],
            |r| r.get(0),
        )
        .expect("row written");
    u64::try_from(ttl).expect("non-negative ttl")
}

#[test]
fn a_weekly_show_s_count_expires_after_its_next_episode_drops() {
    let td = tempfile::tempdir().expect("tempdir");
    let state = cache_only_state(&td);
    seed_next_airing(&state, "weekly", now() + 2 * 60 * 60);
    write_cache_full(&state, "weekly", "sub", Some("current"), &positive(7));
    let ttl = stored_ttl(&state, "weekly");
    // Two hours to the drop plus the provider's grace, not a day.
    assert!(ttl <= 3 * 60 * 60, "ttl {ttl}");
    assert!(ttl > 2 * 60 * 60, "ttl {ttl}");
}

#[test]
fn a_show_with_no_schedule_keeps_the_ongoing_day() {
    let td = tempfile::tempdir().expect("tempdir");
    let state = cache_only_state(&td);
    write_cache_full(&state, "ona", "sub", Some("current"), &positive(12));
    assert_eq!(stored_ttl(&state, "ona"), AVAILABILITY_TTL_ONGOING_SECS);
}

#[test]
fn a_finished_show_keeps_its_month() {
    let td = tempfile::tempdir().expect("tempdir");
    let state = cache_only_state(&td);
    seed_next_airing(&state, "finished", now() + 2 * 60 * 60);
    write_cache_full(&state, "finished", "sub", Some("finished"), &positive(12));
    assert_eq!(
        stored_ttl(&state, "finished"),
        AVAILABILITY_TTL_FINISHED_SECS
    );
}

fn seed_schedule(state: &AppState, kitsu_id: &str, aired: u32, at: u64) {
    let body = format!(
        r#"{{"aired":{aired},"next_episode":{},"next_airing_at":{at},"upcoming":[]}}"#,
        aired + 1
    );
    crate::cache::meta_cache_put(
        &state.cache_pool,
        &format!("airing:v2:{kitsu_id}"),
        &body,
        3600,
    )
    .expect("seed airing row");
}

#[test]
fn a_count_written_behind_the_schedule_is_re_asked_within_the_hour() {
    // Just past a drop: AniList already points at next week's episode
    // 9, the provider still lists 7.
    let td = tempfile::tempdir().expect("tempdir");
    let state = cache_only_state(&td);
    seed_schedule(&state, "behind", 8, now() + 6 * 24 * 60 * 60);
    write_cache_full(&state, "behind", "sub", Some("current"), &positive(7));
    assert!(stored_ttl(&state, "behind") <= 60 * 60);
}

#[test]
fn a_count_level_with_the_schedule_keeps_its_day() {
    let td = tempfile::tempdir().expect("tempdir");
    let state = cache_only_state(&td);
    seed_schedule(&state, "level", 8, now() + 6 * 24 * 60 * 60);
    write_cache_full(&state, "level", "sub", Some("current"), &positive(8));
    assert_eq!(stored_ttl(&state, "level"), AVAILABILITY_TTL_ONGOING_SECS);
}

#[test]
fn a_finished_show_behind_its_total_keeps_its_month() {
    let td = tempfile::tempdir().expect("tempdir");
    let state = cache_only_state(&td);
    seed_schedule(&state, "done-behind", 12, now() + 6 * 24 * 60 * 60);
    write_cache_full(
        &state,
        "done-behind",
        "sub",
        Some("finished"),
        &positive(11),
    );
    assert_eq!(
        stored_ttl(&state, "done-behind"),
        AVAILABILITY_TTL_FINISHED_SECS
    );
}

fn warm_args(kitsu_id: &str, status: &str) -> AvailabilityArgs {
    serde_json::from_value(serde_json::json!({
        "title": kitsu_id,
        "mode": "sub",
        "kitsu_id": kitsu_id,
        "status": status,
    }))
    .expect("args")
}

#[test]
fn the_warm_seeds_schedules_for_shows_on_air_as_well_as_to_come() {
    // A current show's positive row is bounded by its next airing only
    // if the schedule is cached before the warm's probe writes it.
    let td = tempfile::tempdir().expect("tempdir");
    let state = cache_only_state(&td);
    // Ids: 201 airing, 202 premiere, 203 done, 204 fresh.
    write_cache_full(&state, "204", "sub", Some("current"), &positive(3));
    let items = [
        warm_args("201", "current"),
        warm_args("202", "upcoming"),
        warm_args("203", "finished"),
        warm_args("204", "current"),
    ];
    assert_eq!(
        schedule_seed_ids(&state, &items),
        vec!["201".to_string(), "202".to_string()]
    );
}

// --- a schedule landing between a write's read and its put -------------
// The availability write reads no schedule; the airing write then puts
// one and scans for rows to cut before this row exists; the
// availability put lands last. Whichever lands second must cut.

fn negative() -> AvailabilityResponse {
    AvailabilityResponse {
        available: false,
        episode_count: None,
        extra_episodes: Vec::new(),
        episode_count_approximate: false,
        gate_refused: false,
        unsettled: None,
        provider: Some(crate::provider_set::ProviderSet::TEST_DEFAULT),
        versions: Vec::new(),
        extras_unread: false,
        extras_unreachable: false,
    }
}

fn schedule_lands_in_between(state: &AppState, kitsu_id: &str, at: u64, aired: u32) {
    seed_schedule(state, kitsu_id, aired, at);
    crate::commands::availability_reschedule::cut_rows_at_next_airing(
        &state.cache_pool,
        kitsu_id,
        Some(at),
        Some(aired),
        now(),
    );
}

#[test]
fn a_count_put_after_the_schedule_s_scan_is_still_cut() {
    let td = tempfile::tempdir().expect("tempdir");
    let state = cache_only_state(&td);
    let body = positive(7);
    let ttl = availability_row_ttl(&state, "race", Some("current"), &body, now());
    schedule_lands_in_between(&state, "race", now() + 2 * 60 * 60, 7);
    put_availability_row(&state, "race", "sub", Some("current"), &body, ttl);
    let stored = stored_ttl(&state, "race");
    assert!(stored <= 3 * 60 * 60 + 5, "ttl {stored}");
    assert!(stored > 2 * 60 * 60, "ttl {stored}");
}

#[test]
fn a_negative_put_after_the_schedule_s_scan_is_still_cut() {
    let td = tempfile::tempdir().expect("tempdir");
    let state = cache_only_state(&td);
    let body = negative();
    let ttl = availability_row_ttl(&state, "race-neg", Some("current"), &body, now());
    schedule_lands_in_between(&state, "race-neg", now() + 2 * 60 * 60, 7);
    put_availability_row(&state, "race-neg", "sub", Some("current"), &body, ttl);
    let stored = stored_ttl(&state, "race-neg");
    assert!(stored <= 5 * 60 * 60 + 5, "ttl {stored}");
    assert!(stored > 4 * 60 * 60, "ttl {stored}");
}

#[test]
fn a_finished_show_s_month_put_after_a_schedule_is_kept() {
    let td = tempfile::tempdir().expect("tempdir");
    let state = cache_only_state(&td);
    let body = positive(12);
    let ttl = availability_row_ttl(&state, "race-done", Some("finished"), &body, now());
    schedule_lands_in_between(&state, "race-done", now() + 2 * 60 * 60, 12);
    put_availability_row(&state, "race-done", "sub", Some("finished"), &body, ttl);
    assert_eq!(
        stored_ttl(&state, "race-done"),
        AVAILABILITY_TTL_FINISHED_SECS
    );
}
