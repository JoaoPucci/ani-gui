//! `play_syncplay` — resolve natively, then hand off to Syncplay.
//!
//! Mirror of `commands::play::play_external`: same cache + fresh-
//! resolve pipeline, terminal action is a Syncplay spawn instead of
//! a direct player spawn. Lives in its own module (not inline in
//! `commands/syncplay.rs`) so the build_argv/open_syncplay tests
//! and the longer cache-reuse pipeline don't share an aggregate-ccn
//! ceiling — the firm CRAP gate gets tripped by file aggregates,
//! not individual functions.

use crate::app::AppState;
use crate::commands::play::PlayArgs;
use crate::commands::play_cache::try_launch_args_from_cache;
use crate::commands::syncplay::{open_syncplay, SyncplayLaunchArgs};
use crate::config::read_config;
use crate::error::Result;

/// Resolve `args` against the provider and hand the upstream URL to the
/// user's locally-installed Syncplay binary. Behaves like
/// `play::play_external` (same resolution chain, same cache reuse,
/// same referer-inference) but the terminal action is a Syncplay
/// spawn instead of a direct player spawn. Syncplay handles its own
/// wrapped-player flags internally — the argv we pass is just the
/// URL plus an optional `--referrer=` after the `--` separator.
///
/// Answers the token of the watch the history refused once the player
/// started ([`super::play_native_record::record_watch_requested_at`]),
/// for the renderer to send back; `None` once the watch is recorded,
/// or nothing needed to be.
///
/// # Errors
/// Inherits from the native walk and
/// [`super::syncplay::open_syncplay`] (missing binary, spawn
/// failure).
pub async fn play_syncplay(state: &AppState, args: &PlayArgs) -> Result<Option<String>> {
    // The handoff as it was asked for: a show removed from history
    // while its stream is checked or resolved is not stamped by the
    // resolve, nor recorded by the launch that follows.
    let asked = crate::history::guard::Asked::now(&state.history_path, args.kitsu_id.as_deref());
    // When the viewer asked for the watch, which orders it among the
    // show's watches: before the stream is checked or resolved.
    let watch_asked = crate::history::guard::WatchAsked::issued(asked.begun);
    let cfg = read_config(&state.config_path).unwrap_or_default();

    // Reuse the long-term cache the same way play_external does — the
    // embedded player likely just resolved this exact (title, mode,
    // episode) tuple. Without it, the user waits another
    // ~30s for a fresh resolve.
    // Reuse the long-term cache the same way play_external does — the
    // embedded player likely just resolved this exact (title, mode,
    // episode) tuple. The cached referer rides along so
    // Syncplay's wrapped player gets the same flags it would have
    // under play_external.
    if let Some((launch, watch)) = try_launch_args_from_cache(state, args, &cfg).await {
        open_for(launch, &cfg).await?;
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
    open_for(launch, &cfg).await?;
    // The spawn is the watch: recorded once Syncplay has started.
    Ok(crate::commands::play_handoff::record_handoff_watch(state, args, &watch, watch_asked).await)
}

/// Open Syncplay on `launch`, wrapping the player `cfg` names.
///
/// # Errors
/// What [`open_syncplay`] fails with: a missing binary or a failed
/// spawn.
pub(crate) async fn open_for(
    launch: crate::commands::external_player::LaunchArgs,
    cfg: &crate::config::Config,
) -> Result<()> {
    // Syncplay wraps whichever player the user already configured
    // for the "Open in …" item — most users have one media player
    // installed, and routing both flows through the same kind keeps
    // the per-stream flag shapes (referer) consistent between the
    // two surfaces.
    let player_kind = cfg.external_player_kind;
    open_syncplay(&syncplay_launch_for(
        launch,
        cfg.syncplay_binary.clone(),
        player_kind,
        syncplay_player(&cfg.external_player, player_kind).await,
    ))
}

/// The player Syncplay is told to wrap: a bare standard name is the
/// program installed here on Windows and macOS, and the name as typed
/// on Linux (see `syncplay_locate_on`). Looked up off the async
/// workers, since on Windows the lookup may run reg.exe. A failed
/// lookup task leaves the command as typed.
async fn syncplay_player(
    command: &str,
    kind: crate::commands::external_player::ExternalPlayerKind,
) -> String {
    let typed = command.to_string();
    let asked = typed.clone();
    tokio::task::spawn_blocking(move || {
        crate::commands::external_player::syncplay_player_with(
            &asked,
            kind,
            &crate::commands::player_locate::locate_for_syncplay,
        )
    })
    .await
    .unwrap_or(typed)
}

/// A launch projected onto Syncplay's arguments: the stream, the
/// referer and the sidecar tracks the wrapped player needs, plus the
/// binaries and the player kind the flags are shaped for.
pub(crate) fn syncplay_launch_for(
    launch: crate::commands::external_player::LaunchArgs,
    binary: String,
    player_kind: crate::commands::external_player::ExternalPlayerKind,
    player_binary: String,
) -> SyncplayLaunchArgs {
    SyncplayLaunchArgs {
        stream_url: launch.stream_url,
        binary,
        referer: launch.referer,
        player_kind,
        // A blank field passes no --player-path: Syncplay opens the
        // player configured in Syncplay itself.
        player_binary: if player_binary.trim().is_empty() {
            String::new()
        } else {
            player_binary
        },
        subtitle_urls: launch.subtitle_urls,
        subtitles_off: launch.subtitles_off,
        audio_language: launch.audio_language,
    }
}

#[cfg(test)]
#[path = "play_syncplay_projection_test.rs"]
mod projection_tests;

#[cfg(all(test, unix))]
#[path = "play_syncplay_test.rs"]
mod tests;
