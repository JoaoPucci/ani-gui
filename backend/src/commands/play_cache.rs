//! Cache-shaped helpers extracted from `commands::play` so that
//! file's cyclomatic complexity stays under the CRAP ratchet. Four
//! related helpers live here:
//!
//!   • `cached_row_is_live` — the check both replays share: the
//!     row comes from a walked provider and holds fewer tracks than
//!     the cap, its stream passes `upstream_head_ok` and its most
//!     wanted sidecar tracks pass `cached_track_ok`, with the row's
//!     referer, asked together under one deadline.
//!   • `try_serve_cached` — turns a `CachedResolution` row into a
//!     fresh session response when the row is live. Used by the
//!     embedded-player flow's fast path in `play_with_progress`.
//!   • `try_launch_args_from_cache` — sibling of `try_serve_cached`
//!     for the external-player flow: walks the same cache, checks
//!     the row the same way, and returns ready-to-launch
//!     [`LaunchArgs`] (or `None`) so `play_external` can hand mpv a
//!     cached URL without resolving again.
//!   • `stamp_availability_on_cache_hit` — the availability refresh
//!     both replays owe: where no positive row stands, the provider
//!     the cached row's show key names, and the versions it holds
//!     with the one that served marked as carrying the mode, are
//!     stamped on the request's row, as a fresh resolve would have
//!     stamped them; where one stands, only the served version's mode
//!     is merged into it, its window and the rest kept.
//!
//! The readers a row's check is made of — the stream's HEAD ping,
//! the WebVTT prefix, the track's GET — live in
//! `commands::play_cache_tracks` and are re-exported here.
//!
//! The replays are async and depend on `AppState`'s reqwest client +
//! cache pool, so the fixtures in play.rs's test module
//! (`state_with_proxy_origin`, `cached_blank`, `seed_play_cache`)
//! are still used to drive them via wiremock.
//!
//! No behaviour change relative to the previous in-`play.rs`
//! definitions — pure relocation to drop the file's reported CCN.

use crate::app::AppState;
use crate::commands::external_player::LaunchArgs;
use crate::commands::play_cache_tracks::{cached_track_ok, upstream_head_ok};
use crate::commands::play_resolution_cache::{self, CachedResolution};
use crate::commands::session::{
    create_session_with_kind, CreateSessionArgs, CreateSessionResponse,
};
use crate::scraper::provider::{ProviderId, ShowKey};

/// The provider a cached row was resolved through: the one its show
/// key names. A bare key — anidb.app's, written before its removal —
/// names none, and so does the empty key of a row from before the
/// field.
pub(crate) fn cached_row_provider(cached: &CachedResolution) -> Option<ProviderId> {
    if cached.show_id.is_empty() {
        return None;
    }
    ShowKey::parse(&cached.show_id).provider
}

/// Refresh the availability row a served replay stands on, where no
/// positive row stands, with the provider the cached row names and the
/// versions it holds, the one that served marked as carrying the mode,
/// for the request's own show and mode — the embedded player's replay
/// and the handoff's alike, so the affinity a fresh resolve would have
/// written survives the resolution cache outliving the row. Where a
/// positive row stands, only the served version's mode is merged into
/// it, the row's window and every other field kept.
///
/// `at_start` is the row as the caller read it BEFORE the liveness
/// check went out — the same ordering a fresh resolve keeps — so a
/// refresh that lands while the check is in flight owns the row and
/// the replay's count-less positive does not overwrite the exact
/// verdict it just wrote.
pub(crate) async fn stamp_availability_on_cache_hit(
    state: &AppState,
    args: &super::play::PlayArgs,
    cached: &CachedResolution,
    at_start: &crate::commands::availability::RowAtStart,
) {
    let Some(provider) = cached_row_provider(cached) else {
        return;
    };
    crate::commands::availability::stamp_after_cache_hit(
        state,
        args.kitsu_id.as_deref(),
        args.mode.as_str(),
        at_start,
        provider,
        &cached.versions,
        cached.version,
    )
    .await;
}

/// The row a play's stamp is ordered against — its refresh
/// generation, its count of positive writes and the provider it
/// remembers — read before the liveness check, never after it.
pub(crate) async fn row_before_check(
    state: &AppState,
    args: &super::play::PlayArgs,
) -> crate::commands::availability::RowAtStart {
    crate::commands::availability::RowAtStart::read(
        state,
        args.kitsu_id.as_deref(),
        args.mode.as_str(),
    )
    .await
}

/// Whom a cached row is replayed for: the show's remembered captions
/// choice (a BCP 47 tag, or `off`) and the locale the renderer runs
/// in, which the row's check reads tracks for, each `None` when the
/// request names none; and the audio the play's mode asks for, which
/// the session it opens starts on.
#[derive(Debug, Clone, Copy, Default)]
pub(crate) struct Viewer<'a> {
    pub(crate) remembered: Option<&'a str>,
    pub(crate) locale: Option<&'a str>,
    pub(crate) audio: Option<crate::scraper::audio_track::Wanted>,
}

/// How long a cached row may take to prove itself live. The row is
/// a shortcut past a fresh resolve, whose first request answers in
/// a few seconds; a shortcut that takes longer than that is no
/// shortcut, and the proxy's client would otherwise let each URL
/// stall for its own two minutes. The URLs are asked together,
/// so this bounds the whole check.
pub(crate) const CACHED_ROW_CHECK_DEADLINE: std::time::Duration =
    std::time::Duration::from_secs(10);

/// Whether a cached row can still be served: its stream answers the
/// HEAD check, and the user's [`CACHED_ROW_CHECK_TRACKS`] most wanted
/// sidecar tracks read as tracks ([`cached_track_ok`]) — each with the
/// row's referer, which is what the relay sends when it fetches a
/// track. A track is signed like the stream and expires on its own,
/// and a track that fails to load never reaches the player's recovery
/// path, so a row is live only when the tracks it is likely to play
/// are. The URLs are asked together under
/// [`CACHED_ROW_CHECK_DEADLINE`]; the first dead URL ends the check,
/// a track URL that does not parse is dead whether read or not, and a
/// deadline that elapses is a row that is not live.
///
/// Before any of that, the row has to come from a provider the state
/// walks ([`cached_row_is_walked`]). The checks ask whether URLs
/// answer, and an answer is not the stream: a redirect counts as live,
/// and a provider that has left can redirect every URL it ever served
/// to another site, whose page the player would then be handed. And it
/// has to hold fewer tracks than the cap, since a row at the cap may be
/// a listing cut for another choice ([`cached_row_may_be_cut`]).
pub(crate) async fn cached_row_is_live(
    state: &AppState,
    cached: &CachedResolution,
    viewer: Viewer<'_>,
) -> bool {
    cached_row_is_walked(state, cached)
        && !cached_row_may_be_cut(&cached.subtitles)
        && cached_row_is_live_within(state, cached, CACHED_ROW_CHECK_DEADLINE, viewer).await
}

/// Whether a cached row's tracks may be a cut listing: as many as the
/// cap, which a resolve keeps of a longer listing — the tracks the play
/// that wrote the row wanted most, its remembered language and its
/// locale ([`crate::scraper::track_preference::most_wanted_within`]).
/// The row does not record that choice, so a play wanting another
/// could be handed a listing without its language; such a row is not
/// replayed, and the fresh resolve cuts for the play asking. A listing
/// exactly the cap's length reads the same and resolves afresh too. No
/// listing seen comes near the cap, and replay is the opt-in cache.
#[must_use]
pub(crate) fn cached_row_may_be_cut(tracks: &[crate::scraper::provider::SubtitleTrack]) -> bool {
    tracks.len() >= crate::proxy::upstream::SUBTITLE_TRACK_CAP
}

/// Whether a cached row was resolved through a provider the state
/// walks. A row naming another provider, or none — a row from before
/// the field — is not replayed: the play resolves afresh and the
/// fresh row replaces it.
pub(crate) fn cached_row_is_walked(state: &AppState, cached: &CachedResolution) -> bool {
    cached_row_provider(cached).is_some_and(|p| state.providers.order().contains(&p))
}

/// How many of a cached row's tracks its check reads: the one the
/// built-in player starts on and the next most wanted
/// ([`crate::scraper::track_preference::preference_order`]).
pub(crate) const CACHED_ROW_CHECK_TRACKS: usize = 4;

/// [`cached_row_is_live`] under a caller's deadline.
pub(crate) async fn cached_row_is_live_within(
    state: &AppState,
    cached: &CachedResolution,
    deadline: std::time::Duration,
    viewer: Viewer<'_>,
) -> bool {
    let Ok(stream_url) = url::Url::parse(&cached.upstream_url) else {
        return false;
    };
    if cached
        .subtitles
        .iter()
        .any(|t| url::Url::parse(&t.url).is_err())
    {
        return false;
    }
    // The tracks the user most likely turns on, not every one the row
    // lists: a row carries up to the accept cap, every read waits for a
    // token at the host, and one of dozens failing would evict a row
    // whose stream and wanted tracks are fine. A listing's tracks sit
    // together on one host and expire with it, so the ones read stand
    // for the rest.
    let configured = crate::config::read_config(&state.config_path)
        .unwrap_or_default()
        .locale;
    let locale = viewer.locale.unwrap_or(&configured);
    let track_urls: Vec<url::Url> = crate::scraper::track_preference::preferred_first(
        &cached.subtitles,
        crate::scraper::track_preference::Wanted {
            remembered: viewer.remembered.filter(|c| *c != "off"),
            locale,
        },
    )
    .into_iter()
    .take(CACHED_ROW_CHECK_TRACKS)
    .filter_map(|t| url::Url::parse(&t.url).ok())
    .collect();
    // The host counts the check's requests, so each hop waits for a
    // token at the host it reaches, as a probe: behind a player playing
    // there, ahead of background traffic. The proxy's client follows no
    // redirect on its own, so every hop is seen; a check its tokens
    // keep past the deadline reads as not live, and a fresh resolve
    // takes its place.
    let budget = &state.host_budget;
    let stream = async {
        upstream_head_ok(&state.proxy_http, budget, &stream_url, &cached.referer)
            .await
            .then_some(())
            .ok_or(())
    };
    let tracks = track_urls.iter().map(|url| async move {
        cached_track_ok(&state.proxy_http, budget, url, &cached.referer)
            .await
            .then_some(())
            .ok_or(())
    });
    let all = futures_util::future::try_join(stream, futures_util::future::try_join_all(tracks));
    matches!(tokio::time::timeout(deadline, all).await, Ok(Ok(_)))
}

/// Serve a cached row as a fresh CreateSessionResponse when the row
/// is live ([`cached_row_is_live`]), or `None` when its provider is
/// no longer walked, its tracks may be a cut listing, or its stream
/// or one of its tracks is dead, unreachable or answers an error
/// status — the caller falls through to a fresh resolve.
pub(crate) async fn try_serve_cached(
    state: &AppState,
    cached: &CachedResolution,
    viewer: Viewer<'_>,
) -> Option<CreateSessionResponse> {
    if !cached_row_is_live(state, cached, viewer).await {
        return None;
    }
    let session_args = CreateSessionArgs {
        audio: viewer.audio,
        subtitles: cached.subtitles.clone(),
        upstream_url: cached.upstream_url.clone(),
        referer: cached.referer.clone(),
        // What the session of the play that kept the row named, the
        // released resolve's or a video source's; none for a row from
        // before the field.
        origin: cached.origin.clone(),
    };
    let mut resp = create_session_with_kind(state, &session_args, cached.media_kind).ok()?;
    // Tag so the renderer can decide whether a player error is
    // retryable (cache hit can be evicted + re-resolved) or terminal
    // (fresh fetch, no cache to clear).
    resp.cache_hit = true;
    super::play::with_versions_of(&mut resp, &cached.versions, cached.version);
    // The episode the resolve behind the row played; a row from before
    // the field names none.
    resp.episode.clone_from(&cached.played);
    resp.episode_unverified = cached.episode_unverified;
    // The former number the row kept, while the listing the app last had
    // at hand for the row's show leaves it free.
    let tags = crate::commands::listing_tags::get(state, &cached.show_id);
    resp.former_episode = crate::commands::play_native_merge::former_on_replay(
        cached.former_episode.as_deref(),
        tags.as_deref(),
    );
    Some(resp)
}

/// Cache-hit branch of `play_external` and `play_syncplay`: returns
/// ready-to-launch `LaunchArgs` when the play_resolution_cache has a
/// live row ([`cached_row_is_live`]), otherwise `None` (caller falls
/// through to a fresh resolve). A row from a provider no longer
/// walked, a dead stream or a dead track evicts the row before
/// returning None so the next attempt isn't bitten by the same row.
pub(crate) async fn try_launch_args_from_cache(
    state: &AppState,
    args: &super::play::PlayArgs,
    cfg: &crate::config::Config,
) -> Option<(LaunchArgs, super::play_native_record::Watch)> {
    // The replay opt-out covers this surface too: with caching off
    // the row still exists (it carries the watch metadata), but no
    // playback path may replay its URL.
    if !cfg.cache_resolutions {
        return None;
    }
    let cache_key = args.resolution_key();
    let cached = play_resolution_cache::get(&state.cache_pool, &cache_key).ok()??;
    // Captured before the check goes out, like a fresh resolve's
    // answer: a refresh landing during the check owns the row.
    let at_start = row_before_check(state, args).await;
    if !cached_row_is_live(state, &cached, args.viewer()).await {
        play_resolution_cache::evict(&state.cache_pool, &cache_key);
        tracing::info!(
            title = %args.title,
            episode = %args.episode,
            "play_external: cache row unservable (provider not walked, or its tracks may be a cut listing, or the stream's HEAD or a track's read failed, or the check timed out), evicted, resolving afresh",
        );
        return None;
    }
    tracing::info!(
        title = %args.title,
        episode = %args.episode,
        upstream = cached.upstream_url.as_str(),
        "play_external: cache hit (stream and tracks live), launching mpv from cached URL",
    );
    stamp_availability_on_cache_hit(state, args, &cached, &at_start).await;
    let watch = cached_watch(&cached, &args.episode);
    let launch = super::play_handoff::with_starting_audio(
        state,
        cached_launch_args(cached, args, cfg),
        &args.mode,
    )
    .await;
    Some((launch, watch))
}

/// The watch a cached resolution describes, for the command to
/// record once the player has started: the episode played, as the app
/// numbers it — the row records it marked as such, so neither the
/// cached slot nor the sidecar's stamps decide what it reads back as.
pub(crate) fn cached_watch(
    cached: &play_resolution_cache::CachedResolution,
    episode: &str,
) -> super::play_native_record::Watch {
    super::play_native_record::Watch {
        show_id: cached.show_id.clone(),
        title: cached.show_title.clone(),
        ep_no: cached
            .played
            .clone()
            .unwrap_or_else(|| episode.trim().to_string()),
    }
}

/// The launch a cached resolution describes: the row's stream and
/// referer, its sidecar tracks most wanted first — as a fresh resolve
/// orders them — and the user's player settings. The title names the
/// episode the watch records ([`cached_watch`]).
pub(crate) fn cached_launch_args(
    cached: play_resolution_cache::CachedResolution,
    args: &super::play::PlayArgs,
    cfg: &crate::config::Config,
) -> LaunchArgs {
    let played = cached_watch(&cached, &args.episode).ep_no;
    LaunchArgs {
        audio_language: None,
        title: Some(super::play_handoff::window_title(&args.title, &played)),
        stream_url: cached.upstream_url,
        referer: if cached.referer.is_empty() {
            None
        } else {
            Some(cached.referer)
        },
        player_command: cfg.external_player.clone(),
        player_kind: cfg.external_player_kind,
        custom_args_template: Some(cfg.external_player_custom_args.clone()),
        subtitle_urls: super::play_handoff::subtitle_urls_preferred(
            &cached.subtitles,
            args.wanted(&cfg.locale),
        ),
        subtitles_off: args.captions_off()
            || !crate::scraper::track_preference::has_start(
                &cached.subtitles,
                args.wanted(&cfg.locale),
            ),
    }
}

#[cfg(test)]
#[path = "play_cache_test.rs"]
mod tests;

#[cfg(test)]
#[path = "play_cache_replay_prop_test.rs"]
mod replay_prop_tests;

#[cfg(test)]
#[path = "play_ui_locale_test.rs"]
mod ui_locale_tests;

#[cfg(test)]
#[path = "play_cache_audio_test.rs"]
mod audio_tests;
