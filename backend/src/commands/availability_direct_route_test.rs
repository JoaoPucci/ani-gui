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
