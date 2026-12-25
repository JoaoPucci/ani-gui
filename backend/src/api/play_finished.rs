//! `POST /api/play/finished`: a file that holds several episodes was
//! watched to its end.
//!
//! The player asks it only when its play said the file covers more
//! than the episode played ([`crate::commands::play_sources::Covered`]),
//! which only the video sources' mode says, and names how far, as the
//! session said (`covers`): the file the play served, not another
//! source's. The backend decides what it comes to: when a switched-on
//! source keeps the episode's file as holding that far
//! ([`crate::sources::joins`]), the watch is recorded at that last
//! episode, as mark-watched records a watch, and the answer names it,
//! for the renderer to write to the trackers as their progress.
//! Anything else records nothing and names nothing: the switch off, a
//! play the video sources did not take, a finish that names no later
//! episode, or one no kept file holds. A watch at that last episode
//! that does not reach the history — no resolution row to record it
//! from, a row unreadable, the history unable to take it — is the
//! route's error, as mark-watched answers it.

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
    /// The moment the first try of a finish tried again was asked
    /// (`MarkAsk::asked_at` in the api module).
    #[serde(default)]
    asked_at: Option<i64>,
}

/// `POST /api/play/finished`. See the module docs.
///
/// # Errors
/// The watch at the file's last episode not reaching the history: no
/// resolution row to record it from ([`AniError::PlayNotOnRecord`]), a
/// row unreadable, or the history unable to take it. Nothing is named
/// then, so the trackers are told nothing of the file's end the history
/// lacks.
///
/// [`AniError::PlayNotOnRecord`]: crate::error::AniError::PlayNotOnRecord
pub(super) async fn finished(
    State(state): State<Arc<AppState>>,
    Json(ask): Json<FinishedAsk>,
) -> Result<Json<Finished>, crate::error::AniError> {
    let FinishedAsk {
        args,
        covers,
        asked_at,
    } = ask;
    let mut marked = marked(&state, &args, covers).await;
    if let Some(last) = marked {
        // Named only when recorded: the renderer tells the trackers
        // what it is named.
        match super::record_marked(&state, &args, Some(&last.to_string()), asked_at).await? {
            super::Marked::Recorded => {}
            super::Marked::NothingToRecord => marked = None,
            super::Marked::NotOnRecord => return Err(crate::error::AniError::PlayNotOnRecord),
        }
    }
    Ok(Json(Finished { marked }))
}

/// The last episode the file `args` played holds, `covers` as the
/// play's session said, when the video sources took the play and a
/// switched-on source keeps a file of the episode as holding that far.
async fn marked(state: &Arc<AppState>, args: &PlayArgs, covers: Option<u32>) -> Option<u32> {
    // The entry the play was played for, as the sources took it.
    let kitsu = args.sources_kitsu_id()?;
    let on = crate::commands::play_sources::taken(state, Some(kitsu)).await?;
    let first: u32 = args.episode.trim().parse().ok()?;
    let covers = covers.filter(|last| *last > first)?;
    let audio = Audio::for_mode(&args.mode)
        .filter(|audio| *audio == Audio::Dub)
        .unwrap_or(Audio::Sub);
    crate::offer::standing::seated(state, on)
        .iter()
        .any(|seat| {
            let scope =
                crate::sources::facts::ShowScope::new(seat.source.descriptor().id, kitsu, audio);
            crate::sources::joins::covers(&state.cache_pool, &scope, first) == Some(covers)
        })
        .then_some(covers)
}

#[cfg(test)]
#[path = "play_finished_test.rs"]
mod tests;
