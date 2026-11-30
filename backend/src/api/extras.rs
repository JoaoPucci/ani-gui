//! `GET /api/extras`: whether a show's extras can play at all right
//! now. An extra plays only through the providers behind the direct
//! route, hianime today; while every one of them is down
//! ([`crate::commands::availability_extras::source_down`]) the answer is
//! `unreachable`, for every show. The availability answer says the same
//! of a show's own extras; this is for the entry points that start a
//! play from history rather than from a show's row (Continue). Read-only.

use std::sync::Arc;

use axum::extract::State;
use axum::routing::get;
use axum::{Json, Router};
use serde::Serialize;

use crate::app::AppState;

/// Mount the route. Called from [`crate::api::build_api_router`].
pub fn router() -> Router<Arc<AppState>> {
    Router::new().route("/api/extras", get(get_extras))
}

/// Whether extras can play now.
#[derive(Debug, Serialize)]
pub struct ExtrasView {
    /// True while every provider an extra plays through is down.
    pub unreachable: bool,
}

async fn get_extras(State(state): State<Arc<AppState>>) -> Json<ExtrasView> {
    Json(ExtrasView {
        unreachable: crate::commands::availability_extras::source_down(&state),
    })
}
