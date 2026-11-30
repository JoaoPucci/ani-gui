//! The direct route's Diagnostics view (`crate::direct_route`):
//! `GET /api/diagnostics/stream-route` answers whether the flag is on
//! for this launch and where it came from, the providers the
//! launch walks in order, and how often each answered since the flag
//! was first on. Read-only. Split from `api/mod.rs` like `api/hero.rs`.

use std::sync::Arc;

use axum::extract::State;
use axum::routing::get;
use axum::{Json, Router};
use serde::Serialize;

use crate::api::hero::FlagView;
use crate::app::AppState;
use crate::direct_route::counts::Counts;
use crate::direct_route::DIRECT_ROUTE_FIRST;
use crate::scraper::provider::ProviderId;

/// Mount the route. Called from [`crate::api::build_api_router`].
pub fn router() -> Router<Arc<AppState>> {
    Router::new().route("/api/diagnostics/stream-route", get(get_stream_route))
}

/// What the Diagnostics page shows of the direct route.
#[derive(Debug, Serialize)]
pub struct StreamRouteView {
    /// The flag, for this launch.
    pub flag: FlagView,
    /// The providers the launch walks, in order: the direct route
    /// first while the flag is on, for a show placed on it.
    pub order: Vec<ProviderId>,
    /// How often each provider answered while the flag was on.
    pub counts: Counts,
}

async fn get_stream_route(State(state): State<Arc<AppState>>) -> Json<StreamRouteView> {
    let flags = state.flags.settled().await;
    Json(StreamRouteView {
        flag: FlagView {
            name: DIRECT_ROUTE_FIRST.name,
            on: flags.enabled(&DIRECT_ROUTE_FIRST),
            origin: state.flags.origin_of(&DIRECT_ROUTE_FIRST),
        },
        order: crate::direct_route::walked(&state, None),
        counts: crate::direct_route::counts::read(&state),
    })
}

#[cfg(test)]
#[path = "stream_route_test.rs"]
mod tests;
