//! The check's two routes: "what of this show can be played, and how
//! far", for one show and for a list of them.

use std::sync::Arc;

use axum::extract::State;
use axum::Json;

use super::availability_inner::{
    AvailabilityArgs, AvailabilityBatchArgs, AvailabilityBatchResponse, AvailabilityResponse,
};
use crate::app::AppState;
use crate::error::AniError;

/// `POST /api/availability`.
pub(super) async fn check(
    state: State<Arc<AppState>>,
    args: Json<AvailabilityArgs>,
) -> Result<Json<AvailabilityResponse>, AniError> {
    super::post_availability(state, args).await
}

/// `POST /api/availability/batch`.
pub(super) async fn batch(
    state: State<Arc<AppState>>,
    args: Json<AvailabilityBatchArgs>,
) -> Json<AvailabilityBatchResponse> {
    super::post_availability_batch(state, args).await
}

/// `reading`'s answer as the response, carrying the tickets of the
/// work it left running.
#[cfg(test)]
async fn served(
    reading: impl std::future::Future<Output = crate::offer::merge::ShowOffer>,
) -> axum::response::Response {
    use axum::response::IntoResponse;
    Json(reading.await).into_response()
}

#[cfg(test)]
#[path = "availability_test.rs"]
mod tests;
