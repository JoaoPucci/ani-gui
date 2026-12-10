//! `POST /api/play/finished`: a file that holds several episodes was
//! watched to its end.
//!
//! The player asks it only when its play said the file covers more
//! than the episode played ([`crate::commands::play_sources::Covered`]),
//! which only the video sources' mode says. The backend decides what
//! it comes to: when a switched-on source keeps the file of the
//! episode as holding later ones too ([`crate::sources::joins`]), the
//! watch is recorded at the last of them, as mark-watched records a
//! watch, and the answer names it, for the renderer to write to the
//! trackers as their progress. Anything else records nothing and
//! names nothing: the switch off, a play the video sources did not
//! take, an episode no kept file holds more than.

use std::sync::Arc;

use axum::extract::State;
use axum::Json;
use serde::Serialize;

use crate::app::AppState;
use crate::commands::play::PlayArgs;
use crate::sources::Audio;

/// What finishing the file came to.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Finished {
    /// The episode recorded as watched, when finishing the file
    /// recorded one: the last the file holds. `None` records nothing.
    pub marked: Option<u32>,
}

/// What the player asks with: the play, and how far its file goes as
/// its session said.
#[derive(Debug, serde::Deserialize)]
pub(super) struct FinishedAsk {
    #[serde(flatten)]
    args: PlayArgs,
    /// The last episode the file covers, as the play's session said.
    #[serde(default)]
    covers: Option<u32>,
}

/// `POST /api/play/finished`. See the module docs.
pub(super) async fn finished(
    State(state): State<Arc<AppState>>,
    Json(ask): Json<FinishedAsk>,
) -> Json<Finished> {
    let FinishedAsk { args, covers } = ask;
    let _ = covers;
    let mut marked = marked(&state, &args).await;
    if let Some(last) = marked {
        // Named only when recorded: the renderer tells the trackers
        // what it is named.
        if !super::record_marked(&state, &args, Some(&last.to_string())).await {
            marked = None;
        }
    }
    Json(Finished { marked })
}

/// The last episode the file `args` played holds, when the video
/// sources took the play and a switched-on source keeps its file as
/// holding more than the episode.
async fn marked(state: &Arc<AppState>, args: &PlayArgs) -> Option<u32> {
    let on = crate::commands::play_sources::taken(
        state,
        args.kitsu_id.as_deref(),
        args.guess_row.is_some(),
    )
    .await?;
    let kitsu = args
        .kitsu_id
        .as_deref()
        .and_then(crate::history::kitsu_id_in)?;
    let first: u32 = args.episode.trim().parse().ok()?;
    let audio = Audio::for_mode(&args.mode)
        .filter(|audio| *audio == Audio::Dub)
        .unwrap_or(Audio::Sub);
    crate::offer::standing::seated(state, on)
        .iter()
        .find_map(|seat| {
            let scope =
                crate::sources::facts::ShowScope::new(seat.source.descriptor().id, kitsu, audio);
            crate::sources::joins::covers(&state.cache_pool, &scope, first)
        })
}

#[cfg(test)]
#[path = "play_finished_test.rs"]
mod tests;
