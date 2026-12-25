//! The kept row read for one show is the row the batch route would
//! serve a card: the two readings are held to each other over every
//! kind of row.

use super::super::tests::{cache_only_state, close_breaker};
use super::super::{batch_cached, cache_key, AvailabilityBatchArgs, AvailabilityResponse};
use super::kept_row;
use crate::cache::meta_cache_put;
use crate::scraper::provider::ProviderId;

fn row(available: bool, count: Option<u32>, provider: Option<ProviderId>) -> AvailabilityResponse {
    AvailabilityResponse {
        available,
        episode_count: count,
        extra_episodes: Vec::new(),
        episode_count_approximate: false,
        gate_refused: false,
        unsettled: None,
        provider,
        versions: Vec::new(),
    }
}

fn keep(state: &crate::app::AppState, id: &str, row: &AvailabilityResponse) {
    let body = serde_json::to_string(row).expect("serializable");
    meta_cache_put(&state.cache_pool, &cache_key(id, "sub"), &body, 3600).expect("kept");
}

#[tokio::test(start_paused = true)]
async fn the_kept_row_is_the_row_the_batch_route_serves() {
    let td = tempfile::tempdir().expect("td");
    let state = cache_only_state(&td);
    let walked = Some(ProviderId::TestA);
    let rows = [
        ("1", row(true, Some(12), walked)),
        // A positive with no count is served: the show is there.
        ("2", row(true, None, walked)),
        ("3", row(false, None, walked)),
        // Nobody's word, and the word of a provider no longer walked.
        ("4", row(true, Some(12), None)),
        ("5", row(true, Some(12), Some(ProviderId::TestB))),
        (
            "6",
            AvailabilityResponse {
                episode_count_approximate: true,
                ..row(true, Some(13), walked)
            },
        ),
    ];
    for (id, row) in &rows {
        keep(&state, id, row);
    }
    let both = |state: &crate::app::AppState| {
        let batch = batch_cached(
            state,
            &AvailabilityBatchArgs {
                kitsu_ids: (1..=7).map(|n| n.to_string()).collect(),
                mode: "sub".to_string(),
            },
        );
        let kept: std::collections::HashMap<String, bool> = (1..=7)
            .map(|n| n.to_string())
            .filter_map(|id| kept_row(state, &id, "sub").map(|row| (id, row.available)))
            .collect();
        (batch.cached, kept)
    };

    // The provider has answered nothing yet: its "no" does not stand.
    let (batch, kept) = both(&state);
    assert_eq!(kept, batch);
    assert_eq!(kept.get("1"), Some(&true));
    assert_eq!(kept.get("2"), Some(&true));
    assert_eq!(kept.get("6"), Some(&true));
    for absent in ["3", "4", "5", "7"] {
        assert_eq!(kept.get(absent), None, "{absent}");
    }

    // Once it has, its "no" is served too.
    close_breaker(state.providers.gate(ProviderId::TestA));
    let (batch, kept) = both(&state);
    assert_eq!(kept, batch);
    assert_eq!(kept.get("3"), Some(&false));
}

#[tokio::test]
async fn a_row_that_does_not_read_is_no_row() {
    let td = tempfile::tempdir().expect("td");
    let state = cache_only_state(&td);
    meta_cache_put(&state.cache_pool, &cache_key("1", "sub"), "{not json", 3600).expect("kept");
    assert!(kept_row(&state, "1", "sub").is_none());
    assert!(kept_row(&state, "1", "dub").is_none());
}
