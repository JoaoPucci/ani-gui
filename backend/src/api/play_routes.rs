//! The play, download and hand-off routes in each mode. With the
//! switch off each is its released handler, untouched; with it on, a
//! play that names a Kitsu entry, a guessed Continue card's included,
//! goes through the video sources ([`crate::commands::play_sources`]).
//! Mark-watched is one route in both modes: the row it reads back
//! names which writer records the watch.

use std::future::Future;
use std::sync::Arc;

use axum::extract::{Query, State};
use axum::response::sse::{Event, KeepAlive, Sse};
use axum::response::{IntoResponse, Response};
use axum::Json;
use serde::Serialize;
use tokio::sync::mpsc;
use tokio_stream::wrappers::UnboundedReceiverStream;

use crate::app::AppState;
use crate::commands::download::{DownloadArgs, DownloadProgress};
use crate::commands::play::PlayArgs;
use crate::commands::play_sources::{self, taken};
use crate::commands::progress::ProgressLine;
use crate::error::AniError;

/// Whether the video sources take the play `args`.
async fn takes_play(state: &AppState, args: &PlayArgs) -> Option<crate::offer::SourcesOn> {
    taken(state, args.sources_kitsu_id()).await
}

/// `/api/play`.
pub(super) async fn play(
    State(state): State<Arc<AppState>>,
    Json(args): Json<PlayArgs>,
) -> Response {
    match takes_play(&state, &args).await {
        Some(on) => play_sources::played(&state, on, &args, |_| {})
            .await
            .map(Json)
            .into_response(),
        None => super::post_play(State(state), Json(args))
            .await
            .into_response(),
    }
}

/// The episode whose place a play resumes, when Continue opens the
/// file of an earlier one for it (`place` in the query): read apart
/// from the play's own arguments, and never refused, so a query the
/// released handler takes is taken the same way.
#[derive(Debug, Default, serde::Deserialize)]
pub(super) struct Placed {
    place: Option<String>,
}

impl Placed {
    /// The episode named, when it is a whole one.
    fn place(&self) -> Option<u32> {
        self.place.as_deref()?.trim().parse().ok()
    }
}

/// What `/api/play/dub-check` is asked: the session whose dub check
/// the page asks about.
#[derive(Debug, serde::Deserialize)]
pub(super) struct DubCheckAsk {
    session: String,
}

/// `/api/play/dub-check`: where the dub self-check of a play's session
/// stands ([`crate::commands::play_sources_dub_check`]). A session no
/// check runs for, with the switch on or off, has nothing to tell.
pub(super) async fn dub_check(
    State(state): State<Arc<AppState>>,
    Query(ask): Query<DubCheckAsk>,
) -> Result<Json<crate::commands::play_sources_dub_check::DubCheck>, AniError> {
    use crate::commands::play_sources_dub_check::{told, DubCheck, ANSWER_WAIT};
    let session =
        crate::proxy::SessionId::parse(&ask.session).map_err(|_| AniError::InvalidRequestBody)?;
    Ok(Json(DubCheck {
        state: told(&state, &session, ANSWER_WAIT).await,
    }))
}

/// `/api/play/guess-settle`: what is known now, with no request to any
/// source, of a guessed card's guess, asked once the read its page
/// followed ended, landed or not, and before a late record still due is
/// made. With the switch off nothing is.
pub(super) async fn guess_settle(
    State(state): State<Arc<AppState>>,
    Json(ask): Json<crate::sources::registry::guess::GuessSettleAsk>,
) -> Json<crate::sources::registry::guess::GuessSettle> {
    let kitsu = crate::history::kitsu_id_in(&ask.kitsu_id);
    let settle = match (kitsu, taken(&state, kitsu).await) {
        (Some(kitsu), Some(on)) => {
            crate::commands::play_sources_guess::Guess::named(&ask.guess_row, kitsu)
                .known_now(&state, on)
        }
        _ => crate::sources::registry::guess::Settle::Ask,
    };
    Json(settle.told())
}

/// `/api/play/stream`.
pub(super) async fn play_stream(
    State(state): State<Arc<AppState>>,
    Query(args): Query<PlayArgs>,
    Query(placed): Query<Placed>,
) -> Response {
    match takes_play(&state, &args).await {
        Some(on) => streamed(move |progress: Progress<ProgressLine>| async move {
            play_sources::played_at(&state, on, &args, placed.place(), progress).await
        }),
        None => super::get_play_stream(State(state), Query(args))
            .await
            .into_response(),
    }
}

/// `/api/download/stream`.
pub(super) async fn download_stream(
    State(state): State<Arc<AppState>>,
    Query(args): Query<DownloadArgs>,
) -> Response {
    match taken(&state, args.kitsu_id.as_deref()).await {
        Some(on) => streamed(move |progress: Progress<DownloadProgress>| async move {
            let path_env = std::env::var("PATH").unwrap_or_default();
            crate::commands::play_sources_download::download_with_tools(
                &state, on, &args, &path_env, progress,
            )
            .await
        }),
        None => super::get_download_stream(State(state), Query(args))
            .await
            .into_response(),
    }
}

/// `/api/play/external`.
pub(super) async fn external(
    State(state): State<Arc<AppState>>,
    Json(args): Json<PlayArgs>,
) -> Response {
    match takes_play(&state, &args).await {
        Some(on) => crate::commands::play_sources_handoff::external(&state, on, &args)
            .await
            .map(super::handoff::handed_off)
            .into_response(),
        None => super::post_play_external(State(state), Json(args))
            .await
            .into_response(),
    }
}

/// `/api/play/syncplay`.
pub(super) async fn syncplay(
    State(state): State<Arc<AppState>>,
    Json(args): Json<PlayArgs>,
) -> Response {
    match takes_play(&state, &args).await {
        Some(on) => crate::commands::play_sources_handoff::syncplay(&state, on, &args)
            .await
            .map(super::handoff::handed_off)
            .into_response(),
        None => super::syncplay::post_play_syncplay(State(state), Json(args))
            .await
            .into_response(),
    }
}

/// The progress callback a streamed route hands its work.
type Progress<P> = Box<dyn FnMut(P) + Send>;

/// The event stream the released play and download routes answer
/// with: a `progress` event per line the work reports, then one
/// `done` event with its answer or one `error` event, and the stream
/// ends. The work runs on its own task, aborted when the page drops
/// the connection.
fn streamed<P, T, W, Fut>(work: W) -> Response
where
    P: Serialize + 'static,
    T: Serialize,
    W: FnOnce(Progress<P>) -> Fut,
    Fut: Future<Output = Result<T, AniError>> + Send + 'static,
{
    let (tx, rx) = mpsc::unbounded_channel();
    let tx_for_progress = tx.clone();
    let running = work(Box::new(move |progress: P| {
        if let Ok(ev) = Event::default().event("progress").json_data(&progress) {
            let _ = tx_for_progress.send(Ok(ev));
        }
    }));
    let handle = tokio::spawn(async move {
        let final_event = match running.await {
            Ok(resp) => Event::default().event("done").json_data(&resp).ok(),
            Err(e) => Event::default()
                .event("error")
                .json_data(super::ani_error_payload(&e))
                .ok(),
        };
        if let Some(ev) = final_event {
            let _ = tx.send(Ok::<_, std::convert::Infallible>(ev));
        }
    });
    Sse::new(super::abort_on_drop(
        UnboundedReceiverStream::new(rx),
        handle,
    ))
    .keep_alive(KeepAlive::default())
    .into_response()
}

#[cfg(test)]
#[path = "play_routes_test.rs"]
pub(crate) mod tests;

#[cfg(test)]
#[path = "play_routes_dub_check_test.rs"]
mod dub_check_tests;

#[cfg(test)]
#[path = "play_routes_rollback_test.rs"]
mod rollback_tests;

#[cfg(test)]
#[path = "play_routes_guess_test.rs"]
mod guess_tests;
