//! What a handoff answers once its program started, and the route a
//! watch it could not record is sent back to
//! ([`crate::commands::unsaved_watch`]).

use std::sync::Arc;

use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::Json;

use crate::app::AppState;
use crate::error::AniError;

/// A handoff's answer: 202, and the token of its watch when the
/// history refused it (`unsaved_watch`), for the renderer to send back
/// on its retries and to tell the viewer of. A watch on the history, or
/// one a removal, a clear or a newer watch of its row stood over,
/// answers an empty object, `{}`.
#[derive(Debug, serde::Serialize)]
pub(crate) struct HandedOff {
    #[serde(skip_serializing_if = "Option::is_none")]
    unsaved_watch: Option<String>,
}

/// The answer of a handoff whose program started, `unsaved_watch` the
/// token of its watch when the history refused it.
pub(crate) fn handed_off(unsaved_watch: Option<String>) -> (StatusCode, Json<HandedOff>) {
    (StatusCode::ACCEPTED, Json(HandedOff { unsaved_watch }))
}

/// `POST /api/play/unsaved-watch/:token`: try a handoff's watch the
/// history refused again. 204 once it is on the history — sent again
/// too — or once a removal, a clear or a newer watch of its row since
/// the handoff stands over it; 404 `error.play.not_on_record` for a
/// token this backend neither keeps nor recorded — it restarted, or so
/// many watches were refused or saved since that this one is past what
/// it keeps — the history's error, the watch kept, for a write it
/// refused again. A try is the watch as its handoff was asked for: the
/// body carries nothing ([`crate::commands::unsaved_watch::retry`]).
pub(super) async fn post_unsaved_watch(
    State(state): State<Arc<AppState>>,
    Path(token): Path<String>,
) -> Result<StatusCode, AniError> {
    crate::commands::unsaved_watch::retry(&state, &token).await?;
    Ok(StatusCode::NO_CONTENT)
}
