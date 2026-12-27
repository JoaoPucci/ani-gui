//! `play_external` — bridge a Kitsu-resolved title to the user's
//! external media player (default `mpv`).
//!
//! Mirror of `play::play_with_progress`'s resolution chain — same
//! long-term cache reuse, same native walk — but the terminal
//! action is a direct
//! `external_player::open_external_player` spawn instead of a
//! StreamSession + proxy. Lives outside `commands/play.rs` so the
//! play module's ccn stays under the firm CRAP ceiling.

use crate::app::AppState;
use crate::commands::external_player;
use crate::commands::play::PlayArgs;
use crate::commands::play_cache::try_launch_args_from_cache;
use crate::config::read_config;
use crate::error::Result;

/// Resolve `args` through the native walk and hand the stream straight
/// to the user's external player (default `mpv`). No session is
/// registered — the player streams from the upstream directly with
/// the `Referer:` flag.
///
/// Answers the token of the watch the history refused once the player
/// started ([`super::play_native_record::record_watch_requested_at`]),
/// for the renderer to send back; `None` once the watch is recorded,
/// or nothing needed to be.
///
/// # Errors
/// Inherits from the native walk and
/// [`external_player::open_external_player`] (missing binary,
/// non-zero spawn status).
pub async fn play_external(state: &AppState, args: &PlayArgs) -> Result<Option<String>> {
    // The handoff as it was asked for: a show removed from history
    // while its stream is checked or resolved is not stamped by the
    // resolve, nor recorded by the launch that follows.
    let asked = crate::history::guard::Asked::now(&state.history_path, args.kitsu_id.as_deref());
    // When the viewer asked for the watch, which orders it among the
    // show's watches: before the stream is checked or resolved.
    let watch_asked = crate::history::guard::WatchAsked::issued(asked.begun);
    let cfg = read_config(&state.config_path).unwrap_or_default();

    // Long-term cache reuse — same shape as play_with_progress. The
    // embedded player likely just resolved this exact (title, mode,
    // episode) tuple seconds ago; without this the user
    // would wait another 30s for a fresh resolve.
    // HEAD-validate so a stale/dead URL falls through to the fresh
    // path instead of handing mpv a 403.
    if let Some((launch, watch)) = try_launch_args_from_cache(state, args, &cfg).await {
        external_player::open_external_player_off_workers(launch).await?;
        return Ok(crate::commands::play_handoff::record_handoff_watch(
            state,
            args,
            &watch,
            watch_asked,
        )
        .await);
    }

    let (launch, watch) =
        crate::commands::play_handoff::resolve_launch_args(state, args, asked).await?;
    external_player::open_external_player_off_workers(launch).await?;
    // The spawn is the watch: recorded once the player has started.
    Ok(crate::commands::play_handoff::record_handoff_watch(state, args, &watch, watch_asked).await)
}

#[cfg(all(test, unix))]
#[path = "play_external_command_test.rs"]
mod tests;
