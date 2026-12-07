//! How many rows Kitsu served on a page, recorded beside the page
//! the catalogue's read fetched.

use super::*;
use crate::app::AppState;
use crate::cache::meta_cache_entries_prefix;
use crate::foundation::episodes::tests::{fetched, Row};
use crate::offer::testing::{state_switched, NOWHERE};

/// The page key the app keeps page `place` of show `kitsu_id` under.
fn page_key(kitsu_id: &str, place: u32) -> String {
    format!(
        "{}{kitsu_id}:p{place}",
        crate::cache::families::KITSU_EPISODES
    )
}

/// Keep `rows` as page 1 of show 7, the way the app keeps a page, and
/// hand back what was kept.
fn keep(state: &AppState, rows: &[Row]) -> Vec<KitsuEpisode> {
    let episodes = fetched(rows).kept;
    let body = serde_json::to_string(&episodes).expect("page");
    meta_cache_put(&state.cache_pool, &page_key("7", 1), &body, 3600).expect("keep the page");
    episodes
}

fn facts(state: &AppState) -> Vec<(String, String)> {
    meta_cache_entries_prefix(
        &state.cache_pool,
        crate::cache::families::FOUNDATION_EPISODE_PAGE,
    )
    .expect("rows")
}

#[tokio::test]
async fn a_count_recorded_for_a_page_is_read_back_for_that_page() {
    let state = state_switched(NOWHERE, true);
    let on = crate::offer::mode::on_in(&state).await;
    let episodes = keep(&state, &[Row::titled(1), Row::titled(2)]);
    record(&state.cache_pool, on, "7", 1, &episodes, 3);
    assert_eq!(served(&state.cache_pool, "7", 1), Some(3));
    // Another page, and another show's page, have none.
    assert_eq!(served(&state.cache_pool, "7", 2), None);
    assert_eq!(served(&state.cache_pool, "8", 1), None);
    // The count is kept as long as the page it counts.
    let fact = meta_cache_row(&state.cache_pool, &facts(&state)[0].0)
        .expect("the cache")
        .expect("the row");
    assert_eq!(fact.ttl_seconds, 3600);
}

#[tokio::test]
async fn a_count_is_not_recorded_for_a_page_somebody_else_has_written_since() {
    // The read fetched a page and kept it. Before it came to record
    // the count, another reader wrote the page again with other
    // rows. The count is not that page's.
    let state = state_switched(NOWHERE, true);
    let on = crate::offer::mode::on_in(&state).await;
    let fetched_by_us = fetched(&[Row::titled(1)]).kept;
    keep(&state, &[Row::titled(1), Row::titled(2)]);
    record(&state.cache_pool, on, "7", 1, &fetched_by_us, 1);
    assert_eq!(facts(&state), []);
    assert_eq!(served(&state.cache_pool, "7", 1), None);
}

#[tokio::test]
async fn a_count_is_not_recorded_for_a_page_that_is_not_kept() {
    let state = state_switched(NOWHERE, true);
    let on = crate::offer::mode::on_in(&state).await;
    let episodes = fetched(&[Row::titled(1)]).kept;
    record(&state.cache_pool, on, "7", 1, &episodes, 1);
    assert_eq!(facts(&state), []);
}

#[tokio::test]
async fn a_count_is_not_read_for_a_page_whose_rows_have_changed() {
    // The show's own page asked Kitsu again and kept what it got.
    let state = state_switched(NOWHERE, true);
    let on = crate::offer::mode::on_in(&state).await;
    let episodes = keep(&state, &[Row::titled(1), Row::titled(2)]);
    record(&state.cache_pool, on, "7", 1, &episodes, 2);
    keep(&state, &[Row::titled(1), Row::titled(2), Row::titled(3)]);
    assert_eq!(served(&state.cache_pool, "7", 1), None);
}

#[tokio::test]
async fn a_count_is_not_read_for_a_page_written_at_another_time_with_the_same_rows() {
    // Kitsu added rows the parser drops, and the page was read
    // again: the same rows kept, another count served. A count says
    // when the page it counted was written, and this one names
    // another time.
    let state = state_switched(NOWHERE, true);
    let episodes = keep(&state, &[Row::titled(1), Row::titled(2)]);
    let page = meta_cache_row(&state.cache_pool, &page_key("7", 1))
        .expect("the cache")
        .expect("the page");
    let fact = serde_json::json!({
        "served": 2,
        "written": page.fetched_at - 60,
        "rows": digest(&serde_json::to_string(&episodes).expect("page")),
    });
    let key = format!("{}7:p1", crate::cache::families::FOUNDATION_EPISODE_PAGE);
    meta_cache_put(&state.cache_pool, &key, &fact.to_string(), 3600).expect("seed the count");
    assert_eq!(served(&state.cache_pool, "7", 1), None);
    // The same count naming the time the page was written is read.
    let fact = serde_json::json!({ "served": 2, "written": page.fetched_at, "rows": fact["rows"] });
    meta_cache_put(&state.cache_pool, &key, &fact.to_string(), 3600).expect("seed the count");
    assert_eq!(served(&state.cache_pool, "7", 1), Some(2));
}

#[tokio::test]
async fn a_row_that_is_no_count_is_no_count_and_no_failure() {
    let state = state_switched(NOWHERE, true);
    keep(&state, &[Row::titled(1)]);
    let key = format!("{}7:p1", crate::cache::families::FOUNDATION_EPISODE_PAGE);
    for body in ["not json", "{}", r#"{"served":"many"}"#, "[1,2]"] {
        meta_cache_put(&state.cache_pool, &key, body, 3600).expect("seed");
        assert_eq!(served(&state.cache_pool, "7", 1), None, "{body}");
    }
}
