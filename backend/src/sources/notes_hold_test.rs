//! Whether a "not there" holds an episode back: only for a show known
//! to have finished, with no schedule at hand saying more is coming.

use super::*;
use crate::cache::meta_cache_put;
use crate::sources::ShowQuery;

fn pool() -> SqlitePool {
    crate::cache::open_in_memory().expect("in-memory cache")
}

fn show(status: Option<&str>) -> ShowQuery {
    ShowQuery {
        kitsu_id: "7".into(),
        title: "A Show".into(),
        aliases: Vec::new(),
        mal_id: Some(1),
        episode_count: Some(1),
        year: None,
        subtype: None,
        status: status.map(str::to_string),
        filing: crate::sources::Filing::Alone,
        episodes: Vec::new(),
    }
}

/// Kitsu's entry for show 7 as the app keeps it, with `status`.
fn kept_entry(pool: &SqlitePool, status: &str) {
    let body = format!(r#"{{"id":"7","status":"{status}"}}"#);
    meta_cache_put(
        pool,
        &crate::commands::kitsu::anime_detail_key("7"),
        &body,
        3_600,
    )
    .expect("kept");
}

/// AniList's schedule for show 7 as the app keeps it, with the next
/// episode to air, if any.
fn kept_schedule(pool: &SqlitePool, next: Option<u32>) {
    let body = serde_json::json!({
        "aired": next.map_or(1, |n| n - 1),
        "next_episode": next,
        "next_airing_at": next.map(|_| 2_000_000_000_u64),
    })
    .to_string();
    let key = format!("{}7", crate::cache::families::AIRING);
    meta_cache_put(pool, &key, &body, 3_600).expect("kept");
}

#[test]
fn a_finished_show_with_no_schedule_at_hand_is_held() {
    assert!(holds_for(&pool(), &show(Some("finished"))));
}

#[test]
fn an_airing_show_is_never_held() {
    assert!(!holds_for(&pool(), &show(Some("current"))));
}

#[test]
fn a_premiere_kitsu_still_calls_upcoming_is_never_held() {
    // Episode 1 has aired and Kitsu has not moved the show on yet.
    let pool = pool();
    kept_schedule(&pool, Some(2));
    assert!(!holds_for(&pool, &show(Some("upcoming"))));
    assert!(!holds_for(&pool, &show(Some("tba"))));
    assert!(!holds_for(&pool, &show(Some("unreleased"))));
}

#[test]
fn a_show_whose_status_is_unknown_is_never_held() {
    assert!(!holds_for(&pool(), &show(None)));
}

#[test]
fn with_no_status_given_kitsus_kept_entry_is_read() {
    let pool = pool();
    kept_entry(&pool, "finished");
    assert!(holds_for(&pool, &show(None)));
    kept_entry(&pool, "current");
    assert!(!holds_for(&pool, &show(None)));
}

#[test]
fn a_finished_show_a_schedule_says_more_of_is_never_held() {
    let pool = pool();
    kept_schedule(&pool, Some(13));
    assert!(!holds_for(&pool, &show(Some("finished"))));
    kept_schedule(&pool, None);
    assert!(holds_for(&pool, &show(Some("finished"))));
}

proptest::proptest! {
    /// Held exactly when Kitsu says finished and no schedule names a
    /// next episode.
    #[test]
    fn held_only_when_finished_with_nothing_next(
        status in proptest::option::of(proptest::sample::select(
            vec!["finished", "current", "upcoming", "tba", "unreleased", ""],
        )),
        next in proptest::option::of(1u32..100),
    ) {
        proptest::prop_assert_eq!(
            holds(status, next),
            status == Some("finished") && next.is_none()
        );
    }
}
