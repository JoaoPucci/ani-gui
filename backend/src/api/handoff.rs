//! What a handoff answers once its program started, and the route a
//! watch it could not record is sent back to
//! ([`crate::commands::unsaved_watch`]).

use std::sync::Arc;

use axum::body::Bytes;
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
/// refused again.
///
/// The body may carry `asked_at`, the moment the renderer's tries ask
/// from ([`UnsavedAsk`]); with none, or no body, they ask from the
/// handoff's. A body that cannot be read is 400
/// `error.request.invalid_body`, the watch kept: a moment dropped would
/// let an older watch landed since stand over it.
pub(super) async fn post_unsaved_watch(
    State(state): State<Arc<AppState>>,
    Path(token): Path<String>,
    body: Bytes,
) -> Result<StatusCode, AniError> {
    let asked_at = if body.is_empty() {
        None
    } else {
        serde_json::from_slice::<UnsavedAsk>(&body)
            .map_err(|_| AniError::InvalidRequestBody)?
            .asked_at
    };
    crate::commands::unsaved_watch::retry(&state, &token, asked_at).await?;
    Ok(StatusCode::NO_CONTENT)
}

/// A retry's body: the moment, in the history's milliseconds since the
/// epoch, the renderer's tries of the watch ask from — later than the
/// handoff's when an older watch of the show was seen to land after it.
#[derive(Debug, Default, serde::Deserialize)]
pub(super) struct UnsavedAsk {
    #[serde(default)]
    asked_at: Option<i64>,
}
