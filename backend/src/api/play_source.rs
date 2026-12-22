//! The player's source label, in a build with the `flag-overrides`
//! feature: where a session's stream came from
//! ([`crate::commands::play_origin`]) and the audio the session plays.
//! A release has neither this module nor its route, so there the
//! player names no source.
//!
//! - `GET /api/play/source?session=<id>` → `{"origin": {"site",
//!   "server"?, "host"?} | null, "audio": "sub" | "dub" | null}`;
//!   `origin` is null for a session whose play could not say (a replay
//!   of a row kept before the field). A session the backend does not
//!   hold, and an id that is none, are not found.

use std::sync::Arc;

use axum::extract::{Query, State};
use axum::http::StatusCode;
use axum::routing::get;
use axum::{Json, Router};
use serde::{Deserialize, Serialize};

use crate::app::AppState;
use crate::commands::play_origin::PlayOrigin;
use crate::proxy::SessionId;
use crate::scraper::audio_track::Wanted;

/// Mount the route. Called from [`super::flag_overrides_router`].
pub fn router() -> Router<Arc<AppState>> {
    Router::new().route("/api/play/source", get(get_source))
}

/// What the route is asked: the session.
#[derive(Debug, Deserialize)]
struct Asked {
    session: Option<String>,
}

/// Where a session's stream came from, and its audio.
#[derive(Debug, Serialize, PartialEq, Eq)]
pub struct PlaySource {
    /// The origin, when the play could say.
    pub origin: Option<PlayOrigin>,
    /// The audio the session plays, by the mode it was opened in.
    pub audio: Option<&'static str>,
}

async fn get_source(
    State(state): State<Arc<AppState>>,
    Query(asked): Query<Asked>,
) -> Result<Json<PlaySource>, StatusCode> {
    let session = asked
        .session
        .as_deref()
        .and_then(|s| SessionId::parse(s).ok())
        .and_then(|id| state.sessions.get(&id))
        .ok_or(StatusCode::NOT_FOUND)?;
    Ok(Json(PlaySource {
        origin: session.origin.clone(),
        audio: session.audio.map(|audio| match audio {
            Wanted::Original => "sub",
            Wanted::Dubbed => "dub",
        }),
    }))
}
