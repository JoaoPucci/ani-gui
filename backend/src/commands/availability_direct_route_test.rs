//! Which availability rows stand while the direct route is or is not
//! walked. Cases F0-4 and C-2 of `.handoff/dr/cases.md`. Mounted by
//! `#[path]` beside the availability tests and borrowing their state
//! builder and helpers.

use super::tests::{cache_only_state, check_with};
use super::*;
use crate::flags::store::Origin;
use crate::flags::FlagStore;
use crate::scraper::provider::{BrowseHit, ProviderId};
use crate::scraper::table_provider::{listing_of, TableProvider};
use std::sync::Arc;

fn seed(state: &AppState, kitsu_id: &str, body: &str) {
    meta_cache_put(&state.cache_pool, &cache_key(kitsu_id, "sub"), body, 3600).expect("seed row");
}

fn hianime() -> Arc<TableProvider> {
    let mut table = TableProvider::new()
        .answering_as(ProviderId::Hianime)
        .search_default(vec![BrowseHit {
            slug: "the-show-7".into(),
            title: "The Show".into(),
            kind: None,
            jname: None,
        }])
        .listing(7, listing_of(7, 12));
    for n in 1..=12u64 {
        table = table.mode(7000 + n, "sub", true);
    }
    Arc::new(table)
}

fn state(td: &tempfile::TempDir, on: bool) -> AppState {
    let mut state = cache_only_state(td);
    state
        .providers
        .set_order(vec![ProviderId::Megaplay, ProviderId::Hianime]);
    super::tests::close_breaker(state.providers.gate(ProviderId::Hianime));
    super::tests::close_breaker(state.providers.gate(ProviderId::Megaplay));
    if on {
        let store = FlagStore::pending(crate::flags::DECLARED);
        let doc =
            crate::flags::resolve::parse_document(br#"{"flags":{"direct_route_first":true}}"#);
        store.settle(doc.as_ref(), Origin::File);
        state.flags = store;
    }
    state
}

fn args(kitsu_id: &str) -> AvailabilityArgs {
    serde_json::from_value(serde_json::json!({
        "title": "The Show",
        "mode": "sub",
        "kitsu_id": kitsu_id,
        "episode_count": 12
    }))
    .expect("args")
}

const DIRECT_POSITIVE: &str =
    r#"{"available":true,"episode_count":12,"extra_episodes":[],"provider":"megaplay"}"#;
const HIANIME_NEGATIVE: &str = r#"{"available":false,"extra_episodes":[],"provider":"hianime"}"#;

#[tokio::test]
async fn off_the_direct_routes_rows_are_nobodys_word_and_re_probe() {
    // F0-4: a row the direct route wrote while the flag was on.
    let td = tempfile::tempdir().expect("td");
    let state = state(&td, false);
    seed(&state, "801", DIRECT_POSITIVE);
    let table = hianime();
    let got = check_with(&state, &args("801"), &table)
        .await
        .expect("answered");
    assert!(!table.asked().is_empty(), "the row was served");
    assert_eq!(got.provider, Some(ProviderId::Hianime));
}

#[tokio::test]
async fn on_hianimes_miss_yields_to_the_direct_route_for_a_placed_show() {
    // C-2: the direct route is ahead of it and answering.
    let td = tempfile::tempdir().expect("td");
    let state = state(&td, true);
    crate::direct_route::mark_placed(&state, "802", true);
    seed(&state, "802", HIANIME_NEGATIVE);
    assert!(!has_usable_row(&state, "802", "sub"));
}

#[tokio::test]
async fn on_hianimes_miss_stands_for_a_show_the_direct_route_does_not_take() {
    let td = tempfile::tempdir().expect("td");
    let state = state(&td, true);
    crate::direct_route::mark_placed(&state, "803", false);
    seed(&state, "803", HIANIME_NEGATIVE);
    assert!(has_usable_row(&state, "803", "sub"));
}

#[tokio::test]
async fn on_the_direct_routes_rows_stand() {
    let td = tempfile::tempdir().expect("td");
    let state = state(&td, true);
    crate::direct_route::mark_placed(&state, "804", true);
    seed(&state, "804", DIRECT_POSITIVE);
    assert!(has_usable_row(&state, "804", "sub"));
}

#[tokio::test]
async fn on_hianimes_miss_yields_for_a_show_no_placement_is_kept_for() {
    // Nothing says the show is not the direct route's: the miss from
    // behind it waits for a walk to place the show or not.
    let td = tempfile::tempdir().expect("td");
    let state = state(&td, true);
    seed(&state, "805", HIANIME_NEGATIVE);
    assert!(!has_usable_row(&state, "805", "sub"));
}

#[tokio::test]
async fn off_hianimes_miss_stands_whatever_a_placement_kept() {
    let td = tempfile::tempdir().expect("td");
    let state = state(&td, false);
    crate::direct_route::mark_placed(&state, "806", true);
    seed(&state, "806", HIANIME_NEGATIVE);
    assert!(has_usable_row(&state, "806", "sub"));
}

// Cases A-1..A-7 and A-13 of `.handoff/dr/cases.md`: a positive row
// whose walk checked hianime's pick by the show's MyAnimeList id, the
// genre screen standing down, read after the flag turned off.

const CHECKED_POSITIVE: &str = r#"{"available":true,"episode_count":12,"extra_episodes":[],"provider":"hianime","id_checked":true}"#;
const SCREENED_POSITIVE: &str =
    r#"{"available":true,"episode_count":12,"extra_episodes":[],"provider":"hianime"}"#;

/// The row standing at `kitsu_id`'s sub key, as stored.
fn stored(state: &AppState, kitsu_id: &str) -> serde_json::Value {
    let body = crate::cache::meta_cache_get(&state.cache_pool, &cache_key(kitsu_id, "sub"))
        .expect("read")
        .expect("row");
    serde_json::from_str(&body).expect("json")
}

fn batch(state: &AppState, kitsu_id: &str) -> AvailabilityBatchResponse {
    batch_cached(
        state,
        &serde_json::from_value(serde_json::json!({ "kitsu_ids": [kitsu_id], "mode": "sub" }))
            .expect("batch args"),
    )
}

#[tokio::test]
async fn off_a_positive_checked_by_id_is_unknown() {
    // A-1: nothing serves it, and no walk starts from it.
    let td = tempfile::tempdir().expect("td");
    let state = state(&td, false);
    seed(&state, "811", CHECKED_POSITIVE);
    assert!(!has_usable_row(&state, "811", "sub"));
    assert!(batch(&state, "811").cached.is_empty());
    assert_eq!(cached_provider(&state, "811", "sub"), None);
}

#[tokio::test]
async fn off_a_positive_checked_by_id_re_probes_and_the_screened_row_replaces_it() {
    // A-2: the probe walks hianime again, its pick screened by genre,
    // and the row it writes carries no mark.
    let td = tempfile::tempdir().expect("td");
    let state = state(&td, false);
    seed(&state, "812", CHECKED_POSITIVE);
    let table = hianime();
    let got = check_with(&state, &args("812"), &table)
        .await
        .expect("answered");
    assert!(!table.asked().is_empty(), "the row was served");
    assert!(got.available);
    assert!(stored(&state, "812").get("id_checked").is_none());
    assert!(has_usable_row(&state, "812", "sub"));
}

#[tokio::test]
async fn off_a_clean_miss_writes_over_a_positive_checked_by_id() {
    // A-4: the row is no standing positive, so a clean miss is written.
    let td = tempfile::tempdir().expect("td");
    let state = state(&td, false);
    seed(&state, "813", CHECKED_POSITIVE);
    let table = Arc::new(TableProvider::new().answering_as(ProviderId::Hianime));
    let got = check_with(&state, &args("813"), &table)
        .await
        .expect("answered");
    assert!(!got.available);
    assert_eq!(stored(&state, "813")["available"], false);
}

#[tokio::test]
async fn a_positive_stands_where_its_mark_is_no_reason_to_doubt_it() {
    // A-5: on, a row whose pick the genre screen made.
    let td = tempfile::tempdir().expect("td");
    let on = state(&td, true);
    seed(&on, "814", SCREENED_POSITIVE);
    assert!(has_usable_row(&on, "814", "sub"));
    // A-6: on, a row the id checked.
    seed(&on, "815", CHECKED_POSITIVE);
    assert!(has_usable_row(&on, "815", "sub"));
    assert_eq!(
        cached_provider(&on, "815", "sub"),
        Some(ProviderId::Hianime)
    );
    // A-7: off, a row the genre screen made.
    let td_off = tempfile::tempdir().expect("td");
    let off = state(&td_off, false);
    seed(&off, "816", SCREENED_POSITIVE);
    assert!(has_usable_row(&off, "816", "sub"));
    assert_eq!(batch(&off, "816").cached.get("816"), Some(&true));
}

#[tokio::test]
async fn off_an_unread_count_does_not_keep_a_count_checked_by_id() {
    // A-13: a resolve whose rows past Kitsu's count went unread keeps a
    // counted row standing — not one nothing serves.
    let td = tempfile::tempdir().expect("td");
    let state = state(&td, false);
    seed(&state, "817", CHECKED_POSITIVE);
    let at_start = RowAtStart::read(&state, Some("817"), "sub").await;
    stamp_after_native(
        &state,
        Some("817"),
        "sub",
        &at_start,
        ResolveVerdict::served(
            ProviderId::Hianime,
            Some(14),
            &[],
            &crate::direct_route::Route::default(),
        )
        .with_count_unread(true),
    )
    .await;
    let row = stored(&state, "817");
    assert!(row.get("id_checked").is_none());
    assert!(row["episode_count"].is_null());
    assert!(cached_provider(&state, "817", "sub").is_some());
}

// Case A-10 and A-11: the stamps a play, a download, a range and a
// handoff write, and a replay's, carry the mark of the pick that served.

#[tokio::test]
async fn a_served_stamp_carries_the_mark_of_the_pick_that_served() {
    let td = tempfile::tempdir().expect("td");
    let state = state(&td, true);
    // The walk ran with the flag on and the show's id known.
    let checked = crate::direct_route::Route {
        on: true,
        mal: Some(1),
        ..crate::direct_route::Route::default()
    };
    for (id, mode, cap) in [("821", "sub", Some(12)), ("822", "dub", None)] {
        let at_start = RowAtStart::read(&state, Some(id), mode).await;
        stamp_after_native(
            &state,
            Some(id),
            mode,
            &at_start,
            ResolveVerdict::served(ProviderId::Hianime, cap, &[], &checked),
        )
        .await;
        let body = crate::cache::meta_cache_get(&state.cache_pool, &cache_key(id, mode))
            .expect("read")
            .expect("row");
        let row: serde_json::Value = serde_json::from_str(&body).expect("json");
        assert_eq!(row["id_checked"], true, "{mode}");
    }
    // A pick the genre screen made writes no mark.
    let at_start = RowAtStart::read(&state, Some("823"), "sub").await;
    stamp_after_native(
        &state,
        Some("823"),
        "sub",
        &at_start,
        ResolveVerdict::served(
            ProviderId::Hianime,
            Some(12),
            &[],
            &crate::direct_route::Route::default(),
        ),
    )
    .await;
    assert!(stored(&state, "823").get("id_checked").is_none());
}

#[tokio::test]
async fn a_replays_stamp_carries_the_mark_of_the_row_it_replayed() {
    let td = tempfile::tempdir().expect("td");
    let state = state(&td, true);
    let at_start = RowAtStart::read(&state, Some("824"), "sub").await;
    stamp_after_cache_hit(
        &state,
        Some("824"),
        "sub",
        &at_start,
        ProviderId::Hianime,
        true,
        &[],
        None,
    )
    .await;
    assert_eq!(stored(&state, "824")["id_checked"], true);
}
