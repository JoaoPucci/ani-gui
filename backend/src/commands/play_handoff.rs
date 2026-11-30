//! The resolve half the two handoffs share.
//!
//! `play_external` and `play_syncplay` differ only in what they do
//! with a resolved stream — spawn the user's player, or spawn
//! Syncplay pointed at it. Getting the stream is the same work the
//! embedded player does, so it lives here once rather than twice.

use crate::app::AppState;
use crate::commands::external_player::LaunchArgs;
use crate::commands::play::PlayArgs;
use crate::commands::play_native_resolve::NativeResolved;
use crate::config::{read_config, Config};
use crate::error::Result;

/// Resolve `args` through the native walk and describe the launch.
///
/// A handoff is always a click, never a prefetch, so the walk runs at
/// interactive priority against the providers in order, and each
/// breaker hears its attempt's outcome under the same mapping the
/// embedded path uses. The resolve stamps the numbering it learned
/// and hands back the watch to record — the history row and the
/// watched-at stamp — which the command writes once the player has
/// started: the spawn is the watch, and a player that fails to start
/// leaves nothing behind. Both paths go through
/// [`crate::commands::play_native_record`] so they cannot disagree
/// about what a row's number means.
///
/// # Errors
/// The walk's typed verdicts, returned as the walk gave them —
/// [`crate::error::AniError::NoResults`] for a clean miss,
/// [`crate::error::AniError::EpisodeUnavailable`] when the show was
/// found and the requested episode was not (absent from the listing,
/// or carrying no stream in the requested mode), the transport's own
/// errors for weather. Both verdicts are 404s at the route layer and
/// both reach the external-player and Syncplay endpoints through
/// here, so a consumer reading every non-weather miss as a catalogue
/// miss names the wrong thing missing.
///
/// `asked` is the handoff's request, for the numbering the resolve
/// stamps ([`crate::history::guard`]).
pub async fn resolve_launch_args(
    state: &AppState,
    args: &PlayArgs,
    asked: crate::history::guard::Asked<'_>,
) -> Result<(LaunchArgs, crate::commands::play_native_record::Watch)> {
    let cfg = read_config(&state.config_path).unwrap_or_default();
    let prio = crate::scraper::gate::ScrapePriority::Interactive;
    let tail = super::kitsu_tail::KitsuTail::for_entry(state, args.kitsu_id.as_deref());
    // Every listing the resolve picks is recorded, served or not.
    let recorder = crate::commands::listing_tags::Recorder::new(state);
    // The master: mpv, VLC, IINA and Syncplay adapt to it themselves.
    let mut request = args.native_request(
        &cfg.locale,
        Some(&state.history_path),
        tail.as_ref()
            .map(|t| t as &dyn super::play_native_appended::TailSource),
    );
    request.heard = Some(&recorder);
    let at_start = crate::commands::availability::RowAtStart::read(
        state,
        args.kitsu_id.as_deref(),
        &args.mode,
    )
    .await;
    let remembered = at_start.remembered();
    let mut attempt = crate::commands::providers::ResolveAttempt {
        request,
        on_progress: &mut |_| {},
        answered_by: None,
    };
    // The verdict is stamped as the embedded player stamps its own:
    // a served stream names the provider that served it, a clean
    // miss the provider whose miss it is.
    // The order this show walks, the direct route first when its flag
    // is on and the show is placed on it.
    let route = crate::direct_route::route_for(
        state,
        args.kitsu_id.as_deref(),
        prio,
        crate::direct_route::upto_for_version(&args.episode, args.version.is_some()),
    )
    .await;
    let native =
        match crate::commands::providers::run_from(state, &route, remembered, prio, &mut attempt)
            .await
        {
            Ok(attempted) => {
                // The numbering is put right before the row a probe
                // would take instead of the listing that repairs it.
                crate::commands::play_native_record::stamp_numbering(
                    state,
                    &attempted.value,
                    asked,
                );
                crate::commands::availability::stamp_after_native(
                    state,
                    args.kitsu_id.as_deref(),
                    &args.mode,
                    &at_start,
                    crate::commands::availability::ResolveVerdict::served(
                        attempted.provider,
                        attempted.value.episode_cap,
                        &attempted.value.extra_tags,
                    )
                    .with_versions(&attempted.value.versions)
                    .with_played(attempted.value.version)
                    .with_count_unread(attempted.value.unread_past.is_some()),
                )
                .await;
                attempted.value
            }
            Err(ne) => {
                if ne.clean_miss {
                    crate::commands::availability::stamp_after_native(
                        state,
                        args.kitsu_id.as_deref(),
                        &args.mode,
                        &at_start,
                        crate::commands::availability::ResolveVerdict::missed(attempt.answered_by),
                    )
                    .await;
                }
                return Err(ne.error);
            }
        };
    let watch = crate::commands::play_native_record::Watch::of(&native, &args.episode);
    let launch = with_starting_audio(state, launch_args_for(native, args, &cfg), &args.mode).await;
    Ok((launch, watch))
}

/// `launch` told the audio language a play in `mode` starts on, read
/// from the master it plays ([`crate::commands::audio_hint`]): the
/// player reads the upstream master itself, so the proxy's rewrite
/// never reaches it. A handoff is a click, so the read is the player's
/// traffic at the host.
pub(crate) async fn with_starting_audio(
    state: &AppState,
    mut launch: LaunchArgs,
    mode: &str,
) -> LaunchArgs {
    launch.audio_language = crate::commands::audio_hint::audio_hint(
        &state.proxy_http,
        &state.host_budget,
        crate::proxy::upstream::Admission::Player,
        &launch.stream_url,
        launch.referer.as_deref(),
        mode,
    )
    .await
    .map(|hint| hint.language);
    launch
}

/// The launch a resolve describes: the stream, the referer its
/// provider named, the title, and the user's player settings. The
/// title names the episode the watch records
/// ([`crate::commands::play_native_record::matched_episode`]), so the
/// window and history agree on what played.
pub(crate) fn launch_args_for(native: NativeResolved, args: &PlayArgs, cfg: &Config) -> LaunchArgs {
    let played = crate::commands::play_native_record::matched_episode(&native, &args.episode);
    LaunchArgs {
        audio_language: None,
        title: Some(window_title(&args.title, &played)),
        stream_url: native.master_url,
        referer: native.referer,
        player_command: cfg.external_player.clone(),
        player_kind: cfg.external_player_kind,
        custom_args_template: Some(cfg.external_player_custom_args.clone()),
        subtitle_urls: subtitle_urls_preferred(&native.subtitles, args.wanted(&cfg.locale)),
        subtitles_off: args.captions_off()
            || !crate::scraper::track_preference::has_start(
                &native.subtitles,
                args.wanted(&cfg.locale),
            ),
    }
}

/// Record the watch a handoff's player started for `args`, as the
/// embedded play's resolve records its own: under the id the play may
/// record on the row it landed on — for a guessed Continue card's, the
/// card's guess, and only on the card's own listing, never over a show
/// the row records ([`crate::commands::guess_guard`]) — with the note
/// of the guessed card it came from ([`crate::commands::guessed_from`]).
/// A play no guessed card asked for records the page's id and clears
/// the note, as before, unless a card no guess opened asked for it and
/// its line records another show, which stays.
pub(crate) async fn record_handoff_watch(
    state: &AppState,
    args: &PlayArgs,
    watch: &crate::commands::play_native_record::Watch,
    begun: crate::history::guard::Epoch,
) {
    let kitsu_id = crate::commands::guess_guard::guarded(
        state,
        args,
        &watch.show_id,
        args.resolve_kitsu_id(&watch.show_id),
    );
    crate::commands::play_native_record::record_watch_requested_at(
        state,
        watch,
        kitsu_id,
        begun,
        args.card(),
    )
    .await;
}

/// The external player's window title: the show and the episode
/// played.
#[must_use]
pub(crate) fn window_title(show: &str, episode: &str) -> String {
    format!("{show} · ep {episode}")
}

/// The tracks' URLs most wanted first
/// ([`crate::scraper::track_preference::preference_order`]): a player
/// that takes one subtitle file takes the first listed, and a command
/// line that cannot carry them all keeps the first ones.
#[must_use]
pub fn subtitle_urls_preferred(
    tracks: &[crate::scraper::provider::SubtitleTrack],
    wanted: crate::scraper::track_preference::Wanted<'_>,
) -> Vec<String> {
    crate::scraper::track_preference::preferred_first(tracks, wanted)
        .into_iter()
        .map(|t| t.url.clone())
        .collect()
}
