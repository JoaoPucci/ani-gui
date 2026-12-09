//! A play in the video sources: the switch is on, and the play names
//! a Kitsu entry and no guessed card ([`taken`]). The embedded
//! player's play is here; downloads and the hand-offs are beside it
//! ([`super::play_sources_download`], [`super::play_sources_handoff`]),
//! and each resolves through the same plan ([`crate::offer::play`]).
//!
//! A play the video sources serve is recorded under its Kitsu entry
//! ([`crate::history::neutral`]), titled by the catalogue
//! ([`super::play_sources_record`]). Its resolution row is written
//! under the key of the episode it served ([`kept_key`]), as the
//! released play writes its own, so the renderer's mark-watched finds
//! the watch; a play in the video sources never replays a kept row. A
//! guessed card's play, and a play with no Kitsu entry, stay on the
//! released path.

use std::sync::Arc;

use crate::app::AppState;
use crate::commands::play::PlayArgs;
use crate::commands::play_native_record::Watch;
use crate::commands::play_native_versions::VersionKind;
use crate::commands::play_resolution_cache::CachedResolution;
use crate::commands::progress::ProgressLine;
use crate::commands::session::{
    create_session_with_kind, CreateSessionArgs, CreateSessionResponse,
};
use crate::error::Result;
use crate::offer::plan::{Copies, Which};
use crate::offer::play::{Resolved, Wanted};
use crate::offer::{Mode, SourcesOn};
use crate::proxy::MediaKind;
use crate::sources::{Audio, Budget, Captions, EpisodeAsk, RequestClass, Served, SourceId};

/// The video sources' mode, when it takes a play naming `kitsu_id`,
/// asked from a guessed card or not: the switch is on, the play names
/// a Kitsu entry, and no guessed card asked for it.
pub(crate) async fn taken(
    state: &AppState,
    kitsu_id: Option<&str>,
    guessed: bool,
) -> Option<SourcesOn> {
    if guessed || kitsu_id.and_then(crate::history::kitsu_id_in).is_none() {
        return None;
    }
    match crate::offer::mode::of(state).await {
        Mode::Sources(on) => Some(on),
        Mode::Legacy => None,
    }
}

/// What a play, a download or a hand-off asks the video sources, as
/// its request names it.
#[derive(Debug, Clone, Copy)]
pub(crate) struct Request<'a> {
    pub(crate) kitsu: &'a str,
    pub(crate) title: &'a str,
    pub(crate) aliases: &'a [String],
    pub(crate) year: Option<u32>,
    pub(crate) subtype: Option<&'a str>,
    pub(crate) episode_count: Option<u32>,
    pub(crate) mode: &'a str,
    pub(crate) caption: Option<&'a str>,
    pub(crate) locale: &'a str,
    pub(crate) quality: &'a str,
    pub(crate) class: RequestClass,
}

impl<'a> Request<'a> {
    /// The request a play `args` names, for the Kitsu entry `kitsu`,
    /// the viewer's language `locale`.
    pub(crate) fn of_play(args: &'a PlayArgs, kitsu: &'a str, locale: &'a str) -> Self {
        Self {
            kitsu,
            title: &args.title,
            aliases: &args.alt_titles,
            year: args.year,
            subtype: args.subtype.as_deref(),
            episode_count: args.episode_count,
            mode: &args.mode,
            caption: args.caption.as_deref(),
            locale,
            quality: crate::scraper::hls::MASTER,
            // The player's next episode, or an episode a page warms
            // ahead of a click: nobody waits on them yet.
            class: if args.prefetch {
                RequestClass::Preparing
            } else {
                RequestClass::ViewerPlay
            },
        }
    }

    /// What the sources are asked for episode `episode` in the copy
    /// `version` names.
    pub(crate) fn wanted(
        &self,
        episode: &str,
        version: Option<String>,
        copies: Copies,
    ) -> Wanted<'a> {
        let episode = episode.trim().to_string();
        Wanted {
            show: crate::foundation::Ask {
                kitsu_id: self.kitsu,
                title: self.title,
                aliases: self.aliases,
                episode: episode.parse().ok(),
            },
            year: self.year,
            subtype: self.subtype,
            episode_count: self.episode_count,
            ask: EpisodeAsk {
                episode,
                audio: Audio::for_mode(self.mode).unwrap_or(Audio::Sub),
                quality: self.quality.to_string(),
                version,
                captions: Captions {
                    remembered: self.caption.filter(|c| *c != "off").map(str::to_string),
                    locale: self.locale.to_string(),
                },
                budget: Budget::default(),
            },
            copies,
            class: self.class,
        }
    }
}

/// The copy a request's version names, by the label its source lists
/// it under: none for the standard one, which the episode's number
/// plays.
pub(crate) fn copy_named(version: Option<VersionKind>) -> Option<String> {
    version
        .filter(|v| *v != VersionKind::Standard)
        .map(|v| v.as_str().to_string())
}

/// The watch a play served for the Kitsu entry `kitsu` describes: the
/// neutral key, the catalogue's title, and the episode served: the row
/// a source with a list of its own matched, which a request by the
/// number an earlier version gave it names by another, or the
/// `episode` asked of a source asked by number.
pub(crate) fn watch_of(kitsu: &str, resolved: &Resolved, episode: &str) -> Watch {
    Watch {
        show_id: crate::history::neutral::key(kitsu),
        title: resolved.show.title.clone(),
        ep_no: resolved
            .played
            .served
            .listed
            .as_ref()
            .map_or_else(|| episode.trim().to_string(), |row| row.episode.clone()),
    }
}

/// The page told the play is still working, on the progress path the
/// released play reports its searches on.
pub(crate) fn told_still_working<F: FnMut(ProgressLine) + Send>(
    on_progress: &mut F,
) -> impl FnMut(SourceId) + Send + '_ {
    move |_: SourceId| on_progress(ProgressLine::StillWorking)
}

/// The line a download's progress shows while a source is asked past
/// the watchdog: still looking, never which site.
pub(crate) fn still_downloading(_: SourceId) -> String {
    super::download::STILL_LOOKING.to_string()
}

/// The embedded player's play of `args` in the video sources, for the
/// Kitsu entry `kitsu`.
///
/// # Errors
/// [`crate::error::AniError::NotPlayableNow`] or
/// [`crate::error::AniError::EpisodeUnavailable`] when nothing served
/// it; what the session's creation fails with.
pub async fn play<F>(
    state: &Arc<AppState>,
    on: SourcesOn,
    args: &PlayArgs,
    mut on_progress: F,
) -> Result<CreateSessionResponse>
where
    F: FnMut(ProgressLine) + Send,
{
    let kitsu = args
        .kitsu_id
        .as_deref()
        .and_then(crate::history::kitsu_id_in)
        .unwrap_or_default();
    let asked = crate::history::guard::Asked::now(&state.history_path, Some(kitsu));
    let cfg = crate::config::read_config(&state.config_path).unwrap_or_default();
    let locale = args.locale.clone().unwrap_or(cfg.locale);
    let request = Request::of_play(args, kitsu, &locale);
    let wanted = request.wanted(&args.episode, copy_named(args.version), Copies::FallBack);
    let resolved = crate::offer::play::resolve(
        state,
        on,
        &wanted,
        &mut told_still_working(&mut on_progress),
    )
    .await?;
    let watch = watch_of(kitsu, &resolved, &args.episode);
    if args.writes_history() {
        super::play_sources_record::write_resolved(state, &watch, asked, args.card());
    }
    let version = played_version(args.version, &resolved.played);
    let stream = &resolved.played.served.stream;
    // The row mark-watched reads the watch back from.
    crate::commands::play_resolution_cache::store(
        state,
        asked,
        &kept_key(args, &watch),
        &kept_row(&watch, &resolved.played.served, version),
    );
    let session = CreateSessionArgs {
        audio: crate::scraper::audio_track::Wanted::for_mode(&args.mode),
        upstream_url: stream.url.clone(),
        referer: stream.referer.clone().unwrap_or_default(),
        subtitles: stream.subtitles.clone(),
    };
    Ok(answered(
        create_session_with_kind(state, &session, MediaKind::Hls)?,
        watch,
        &resolved.played.served,
        version,
    ))
}

/// The key the row a play keeps is read back under: the play's own,
/// unless the episode `watch` served is one the request named by
/// another number. The renderer marks the episode served watched, so
/// the row is kept under that episode's key, with the copy the play
/// named, as the released play keeps it.
pub(crate) fn kept_key(args: &PlayArgs, watch: &Watch) -> String {
    if super::play_native_episode::tag_matches(&watch.ep_no, args.episode.trim()) {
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

/// The row mark-watched reads `watch` back from, for the stream
/// `served` in the copy `version`.
pub(crate) fn kept_row(
    watch: &Watch,
    served: &Served,
    version: Option<VersionKind>,
) -> CachedResolution {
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
#[path = "play_sources_test.rs"]
mod tests;
