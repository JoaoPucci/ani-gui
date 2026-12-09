//! The row the check keeps of a show in one audio, read without
//! asking anybody: the reading the batch route gives each card
//! ([`super::batch_cached`]), for one show.
//!
//! A row is served while the provider whose word it is is one the
//! state walks, and, for a "no", while that provider can stand behind
//! it now. A positive row is served with or without a count: the
//! count is the interactive check's to refuse, which asks again
//! rather than serve one that was never read.

use crate::app::AppState;
use crate::cache::{meta_cache_get, meta_cache_row};

use super::{cache_key, negative_row_is_backed, row_is_walked, AvailabilityResponse};

/// The row kept for `kitsu_id` in `mode`, when one is kept that a
/// reader may be served. Makes no request.
#[must_use]
pub(crate) fn kept_row(
    state: &AppState,
    kitsu_id: &str,
    mode: &str,
) -> Option<AvailabilityResponse> {
    let body = meta_cache_get(&state.cache_pool, &cache_key(kitsu_id, mode)).ok()??;
    let row: AvailabilityResponse = serde_json::from_str(&body).ok()?;
    let stands =
        row_is_walked(state, &row) && (row.available || negative_row_is_backed(state, &row));
    stands.then_some(row)
}

/// The row kept for `kitsu_id` in `mode` that says the show is there,
/// read past its window: what a source was last seen with, for a
/// reader that reads it only for what cannot be played now. A "no"
/// is never read past its window. Makes no request.
#[must_use]
pub(crate) fn seen_row(
    state: &AppState,
    kitsu_id: &str,
    mode: &str,
) -> Option<AvailabilityResponse> {
    let kept = meta_cache_row(&state.cache_pool, &cache_key(kitsu_id, mode)).ok()??;
    let row: AvailabilityResponse = serde_json::from_str(&kept.body).ok()?;
    (row.available && row_is_walked(state, &row)).then_some(row)
}

#[cfg(test)]
#[path = "availability_kept_test.rs"]
mod tests;
