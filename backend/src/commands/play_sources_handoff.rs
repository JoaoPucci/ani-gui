//! The external player's and Syncplay's plays in the video sources:
//! the episode resolved through the same plan as the embedded
//! player's ([`crate::offer::play`]), the stream handed to the
//! player, and the watch recorded under the Kitsu entry once the
//! player has started ([`super::play_sources_record`]) — or, for a
//! guessed Continue card's, on the card's own row, with the show's id
//! only once the guess settled ([`super::play_sources_guess`]): a
//! hand-off starts no read of its own, as nobody holds a slip for it.
//! As in the released hand-offs, a player that did not start records
//! nothing, and a watch the history refused is handed to the renderer
//! to try again ([`super::unsaved_watch`]).

use std::sync::Arc;

use crate::app::AppState;
use crate::commands::external_player::LaunchArgs;
use crate::commands::play::PlayArgs;
use crate::commands::play_native_record::Watch;
use crate::config::Config;
use crate::error::Result;
use crate::offer::plan::Copies;
use crate::offer::SourcesOn;

use super::play_sources::{copy_named, watch_for, Request};
use super::play_sources_guess::Guess;
use crate::sources::registry::guess::Settle;

/// Open the external player on the episode `args` asks for. Answers
/// the token of a watch the history refused, as
/// [`super::play_external_command::play_external`] does.
///
/// # Errors
/// What the resolve or the player's start failed with.
pub async fn external(
    state: &Arc<AppState>,
    on: SourcesOn,
    args: &PlayArgs,
) -> Result<Option<String>> {
    let asked = crate::history::guard::WatchAsked::now(&state.history_path);
    let cfg = crate::config::read_config(&state.config_path).unwrap_or_default();
    let (launch, watch, id) = launch(state, on, args, &cfg).await?;
    crate::commands::external_player::open_external_player_off_workers(launch).await?;
    // The spawn is the watch: recorded once the player has started.
    Ok(super::play_native_record::record_watch_requested_at(
        state,
        &watch,
        id.as_deref(),
        asked,
        args.card(),
    )
    .await)
}

/// Open Syncplay on the episode `args` asks for, wrapping the
/// configured player. Answers the token of a watch the history
/// refused, as [`super::play_external_command::play_external`] does.
///
/// # Errors
/// What the resolve or Syncplay's start failed with.
pub async fn syncplay(
    state: &Arc<AppState>,
    on: SourcesOn,
    args: &PlayArgs,
) -> Result<Option<String>> {
    let asked = crate::history::guard::WatchAsked::now(&state.history_path);
    let cfg = crate::config::read_config(&state.config_path).unwrap_or_default();
    let (launch, watch, id) = launch(state, on, args, &cfg).await?;
    super::play_syncplay::open_for(launch, &cfg).await?;
    // The spawn is the watch: recorded once Syncplay has started.
    Ok(super::play_native_record::record_watch_requested_at(
        state,
        &watch,
        id.as_deref(),
        asked,
        args.card(),
    )
    .await)
}

/// What the player is handed for `args`, the watch it records, and the
/// Kitsu id that watch records on a guessed card's row: the streamed
/// show's once the guess settled, none before (a Kitsu entry's own row
/// is keyed by it).
async fn launch(
    state: &Arc<AppState>,
    on: SourcesOn,
    args: &PlayArgs,
    cfg: &Config,
) -> Result<(LaunchArgs, Watch, Option<String>)> {
    let kitsu = args.sources_kitsu_id().unwrap_or_default();
    let guess = Guess::of(args, kitsu);
    let settled = guess.is_some_and(|g| g.settle(state, on, args, false) == Settle::Settled);
    let locale = args.locale.clone().unwrap_or_else(|| cfg.locale.clone());
    let wanted = Request::of_play(args, kitsu, &locale).wanted(
        &args.episode,
        copy_named(args.version),
        Copies::FallBack,
    );
    let resolved = crate::offer::play::resolve(state, on, &wanted, &mut |_| {}).await?;
    let watch = watch_for(state, (guess, kitsu), &resolved, &args.episode);
    let id = settled.then(|| kitsu.to_string());
    let stream = resolved.played.served.stream;
    let wants = args.wanted(&cfg.locale);
    let launch = LaunchArgs {
        audio_language: None,
        title: Some(super::play_handoff::window_title(&args.title, &watch.ep_no)),
        subtitle_urls: super::play_handoff::subtitle_urls_preferred(&stream.subtitles, wants),
        subtitles_off: args.captions_off()
            || !crate::scraper::track_preference::has_start(&stream.subtitles, wants),
        stream_url: stream.url,
        referer: stream.referer,
        player_command: cfg.external_player.clone(),
        player_kind: cfg.external_player_kind,
        custom_args_template: Some(cfg.external_player_custom_args.clone()),
    };
    let launch = super::play_handoff::with_starting_audio(state, launch, &args.mode).await;
    Ok((launch, watch, id))
}
