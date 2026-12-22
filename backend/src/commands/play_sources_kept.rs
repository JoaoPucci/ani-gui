//! What a play in the video sources keeps and tells of what served
//! it: the watch, the resolution row mark-watched reads back and the
//! key it is kept under, the session's account of the episode, and the
//! copy said to have played.

use crate::app::AppState;
use crate::commands::play::PlayArgs;
use crate::commands::play_native_record::Watch;
use crate::commands::play_native_versions::VersionKind;
use crate::commands::play_origin::PlayOrigin;
use crate::commands::play_resolution_cache::CachedResolution;
use crate::commands::play_sources_guess::Guess;
use crate::commands::session::{CreateSessionArgs, CreateSessionResponse};
use crate::offer::plan::Which;
use crate::offer::play::Resolved;
use crate::proxy::MediaKind;
use crate::sources::Served;

/// The watch a play served for the Kitsu entry `kitsu` describes: the
/// neutral key, the catalogue's title, and the episode served: the row
/// a source with a list of its own matched, which a request by the
/// number an earlier version gave it names by another, or the
/// `episode` asked of a source asked by number.
pub(crate) fn watch_of(kitsu: &str, resolved: &Resolved, episode: &str) -> Watch {
    Watch {
        show_id: crate::history::neutral::key(kitsu),
        title: resolved.show.title.clone(),
        ep_no: served_episode(resolved, episode),
    }
}

/// The watch of a play of the Kitsu entry `kitsu` that `resolved`
/// served for `episode`: a guessed card's, on the card's own row
/// ([`Guess::watch`]), else the entry's ([`watch_of`]).
pub(crate) fn watch_for(
    state: &AppState,
    (guess, kitsu): (Option<Guess<'_>>, &str),
    resolved: &Resolved,
    episode: &str,
) -> Watch {
    match guess {
        Some(guess) => guess.watch(state, served_episode(resolved, episode)),
        None => watch_of(kitsu, resolved, episode),
    }
}

/// The episode served: the row a source with a list of its own
/// matched, else the `episode` asked of a source asked by number.
fn served_episode(resolved: &Resolved, episode: &str) -> String {
    resolved
        .played
        .served
        .listed
        .as_ref()
        .map_or_else(|| episode.trim().to_string(), |row| row.episode.clone())
}

/// The key the row a play keeps is read back under: the play's own,
/// unless the episode `watch` served is one the request named by
/// another number. The renderer marks the episode served watched, so
/// the row is kept under that episode's key, with the copy the play
/// named, as the released play keeps it. A guessed card's play keeps
/// it apart, under the card ([`scoped`]).
pub(crate) fn kept_key(args: &PlayArgs, watch: &Watch) -> String {
    scoped(played_key(args, watch), args.guess_row.as_deref())
}

/// [`kept_key`] before it is scoped to a card.
fn played_key(args: &PlayArgs, watch: &Watch) -> String {
    if crate::commands::play_native_episode::tag_matches(&watch.ep_no, args.episode.trim()) {
        return args.resolution_key();
    }
    crate::commands::play_resolution_cache::cache_key_for_version(
        &args.title,
        &args.mode,
        &watch.ep_no,
        args.year,
        args.episode_count,
        args.subtype.as_deref(),
        args.version,
    )
}

/// `key`, a resolution-cache key, scoped to the guessed card whose row
/// is `guess_row`, if any: the watch a guessed card's play keeps names
/// the card's row, and a play of the same show, which names the show's,
/// must not read it, nor another card's. The key is extended, so what
/// reads keys by their start still finds it.
#[must_use]
pub(crate) fn scoped(key: String, guess_row: Option<&str>) -> String {
    match guess_row {
        Some(row) => format!("{key}\u{0}guess\u{0}{row}"),
        None => key,
    }
}

/// The key mark-watched reads a play's watch back under for `args`:
/// in the video sources' mode, the key a play of `args` keeps it under
/// ([`kept_key`]), scoped to its card; else the released one. The mode
/// is read from any show the mark names: Home marks a guess that landed
/// on its card's own listing by the show's Kitsu id, with no guess id.
pub(crate) async fn marked_key(state: &AppState, args: &PlayArgs) -> String {
    let named = args.sources_kitsu_id().or(args.kitsu_id.as_deref());
    match super::taken(state, named).await {
        Some(_) => scoped(args.resolution_key(), args.guess_row.as_deref()),
        None => args.resolution_key(),
    }
}

/// The row mark-watched reads `watch` back from, for the stream
/// `played` served in the copy `version`.
pub(crate) fn kept_row(
    watch: &Watch,
    played: &crate::offer::run::Played,
    version: Option<VersionKind>,
) -> CachedResolution {
    let served = &played.served;
    let stream = &served.stream;
    CachedResolution {
        upstream_url: stream.url.clone(),
        referer: stream.referer.clone().unwrap_or_default(),
        media_kind: MediaKind::Hls,
        show_id: watch.show_id.clone(),
        show_title: watch.title.clone(),
        resolved_slot: None,
        played: Some(watch.ep_no.clone()),
        former_episode: served.listed.as_ref().and_then(|row| row.former.clone()),
        episode_unverified: served.listed.as_ref().is_some_and(|row| row.unverified),
        subtitles: stream.subtitles.clone(),
        kitsu_id: None,
        versions: Vec::new(),
        version,
        origin: Some(origin_of(played)),
    }
}

/// Where the stream `played` served came from: the source, the server
/// and the page's host as it read them.
fn origin_of(played: &crate::offer::run::Played) -> PlayOrigin {
    PlayOrigin::of(played.source.label(), &played.served.stream.read_from)
}

/// What the session of a play `played` served in `mode` is opened on:
/// the stream, its referer and its subtitles, and the audio the mode
/// asks for.
pub(crate) fn session_args(played: &crate::offer::run::Played, mode: &str) -> CreateSessionArgs {
    let stream = &played.served.stream;
    CreateSessionArgs {
        audio: crate::scraper::audio_track::Wanted::for_mode(mode),
        upstream_url: stream.url.clone(),
        referer: stream.referer.clone().unwrap_or_default(),
        subtitles: stream.subtitles.clone(),
        origin: Some(origin_of(played)),
    }
}

/// The session `session`, telling the player what played: `watch`'s
/// episode, the number an earlier version gave it and whether it could
/// be verified, as `served` read them, in the copy `version`.
pub(crate) fn answered(
    session: CreateSessionResponse,
    watch: Watch,
    served: &Served,
    version: Option<VersionKind>,
) -> CreateSessionResponse {
    CreateSessionResponse {
        episode: Some(watch.ep_no),
        former_episode: served.listed.as_ref().and_then(|row| row.former.clone()),
        episode_unverified: served.listed.as_ref().is_some_and(|row| row.unverified),
        version,
        ..session
    }
}

/// The version that played: the copy the source names as the one that
/// served, when the show is listed in several; otherwise the one asked
/// for when its copy served, none when the numbered copy served in its
/// place.
pub(crate) fn played_version(
    asked: Option<VersionKind>,
    played: &crate::offer::run::Played,
) -> Option<VersionKind> {
    played
        .served
        .listed
        .as_ref()
        .and_then(|row| row.copy)
        .or_else(|| asked.filter(|_| played.which == Which::AsAsked))
}

#[cfg(test)]
#[path = "play_sources_kept_prop_test.rs"]
mod scoped_prop_tests;
