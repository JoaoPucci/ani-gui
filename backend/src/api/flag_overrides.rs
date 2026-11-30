//! The Debug page's flag overrides (`crate::flags::overrides`), in a
//! build with the `flag-overrides` feature. A release has neither the
//! module nor these routes, so there `GET /api/flags/overrides` is not
//! found, and that absence is how the renderer knows to show no panel.
//!
//! - `GET /api/flags/overrides` → every declared flag: its value for
//!   this launch and where it came from, what it would be without an
//!   override (the Default the page offers) and where that came from,
//!   the launch's override, and the override saved for the next launch.
//! - `PUT /api/flags/overrides/:name` `{"value": true | false | null}`
//!   → the same view, with `name`'s saved override set, or removed for
//!   `null`. It applies at the next launch: this launch's values stay.
//!   A name no flag is declared under is a bad request.

use std::sync::Arc;

use axum::extract::{Path, State};
use axum::routing::{get, put};
use axum::{Json, Router};
use serde::{Deserialize, Serialize};

use crate::app::AppState;
use crate::error::AniError;
use crate::flags::store::{Origin, SaveError};
use crate::flags::FlagValue;

/// Mount the routes. Called from [`crate::api::build_api_router`].
pub fn router() -> Router<Arc<AppState>> {
    Router::new()
        .route("/api/flags/overrides", get(get_overrides))
        .route("/api/flags/overrides/:name", put(put_override))
}

/// One declared flag, as the Debug page's panel shows it.
#[derive(Debug, Serialize, PartialEq, Eq)]
pub struct OverrideRow {
    /// The flag's name.
    pub name: &'static str,
    /// Its value for this launch.
    pub value: bool,
    /// Where that came from: `override`, or what decided the launch.
    pub origin: Origin,
    /// Its value for this launch without an override.
    pub base: bool,
    /// Where that came from.
    pub base_origin: Origin,
    /// The override this launch applied, if any.
    pub launch: Option<bool>,
    /// The override saved for the next launch, if any.
    pub saved: Option<bool>,
}

/// The panel's view: every declared flag, in declaration order.
#[derive(Debug, Serialize, PartialEq, Eq)]
pub struct OverridesView {
    /// The flags.
    pub flags: Vec<OverrideRow>,
}

/// `PUT /api/flags/overrides/:name`'s body.
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct OverrideBody {
    /// On, off, or `null` for no override. Required: a body without it
    /// is refused rather than read as `null`.
    pub value: Option<bool>,
}

fn on(v: Option<FlagValue>) -> bool {
    v == Some(FlagValue::Bool(true))
}

async fn view(state: &AppState, saved: &crate::flags::overrides::Overrides) -> OverridesView {
    let flags = state.flags.settled().await;
    let store = &state.flags;
    let base = store.base();
    let launch = store.launch_overrides();
    OverridesView {
        flags: store
            .decls()
            .iter()
            .map(|d| OverrideRow {
                name: d.name,
                value: on(flags.get(d.name)),
                origin: store.origin_of(d),
                base: on(base.get(d.name)),
                base_origin: store.origin(),
                launch: launch.get(d.name).copied(),
                saved: saved.get(d.name).copied(),
            })
            .collect(),
    }
}

async fn get_overrides(State(state): State<Arc<AppState>>) -> Json<OverridesView> {
    let saved = state.flags.saved_overrides();
    Json(view(&state, &saved).await)
}

async fn put_override(
    State(state): State<Arc<AppState>>,
    Path(name): Path<String>,
    body: axum::body::Bytes,
) -> Result<Json<OverridesView>, AniError> {
    // An object that names `value`: serde would read `[true]` as the
    // struct's fields in order, and `{}` as a `null` nobody sent.
    let body: OverrideBody = match serde_json::from_slice(&body) {
        Ok(serde_json::Value::Object(o)) if o.contains_key("value") => {
            serde_json::from_value(serde_json::Value::Object(o)).ok()
        }
        _ => None,
    }
    .ok_or(AniError::InvalidRequestBody)?;
    let saved = state
        .flags
        .save_override(&name, body.value)
        .await
        .map_err(|e| match e {
            SaveError::Undeclared => AniError::InvalidRequestBody,
            SaveError::NoFile => AniError::Io,
            SaveError::Write => AniError::Io,
        })?;
    Ok(Json(view(&state, &saved).await))
}
