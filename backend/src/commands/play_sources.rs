//! A play in the video sources: the switch is on, and the play names
//! a Kitsu entry and no guessed card ([`taken`]). The embedded
//! player's play is here; downloads and the hand-offs are beside it
//! ([`super::play_sources_download`], [`super::play_sources_handoff`]),
//! and each resolves through the same plan ([`crate::offer::play`]).
//!
//! A play the video sources serve is recorded under its Kitsu entry
//! ([`crate::history::neutral`]), titled by the catalogue
//! ([`super::play_sources_record`]). Its resolution row is written
//! under the play's own key, as the released play writes its own, so
//! the renderer's mark-watched finds the watch; a play in the video
//! sources never replays a kept row. A guessed card's play, and a
//! play with no Kitsu entry, stay on the released path.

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
use crate::sources::{Audio, Budget, Captions, EpisodeAsk, SourceId};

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
/// neutral key, the catalogue's title, the episode asked.
pub(crate) fn watch_of(kitsu: &str, resolved: &Resolved, episode: &str) -> Watch {
    Watch {
        show_id: crate::history::neutral::key(kitsu),
        title: resolved.show.title.clone(),
        ep_no: episode.trim().to_string(),
    }
}

/// The page told the play is still working, on the progress path the
/// released play reports its searches on.
pub(crate) fn told_searching<F: FnMut(ProgressLine) + Send>(
    on_progress: &mut F,
) -> impl FnMut(SourceId) + Send + '_ {
    move |id: SourceId| {
        on_progress(ProgressLine::Searching {
            provider: id.label().to_string(),
        });
    }
}

/// The line a download's progress shows while a source is asked past
/// the watchdog.
pub(crate) fn still_downloading(id: SourceId) -> String {
    format!("Searching {}...", id.label())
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
    let resolved =
        crate::offer::play::resolve(state, on, &wanted, &mut told_searching(&mut on_progress))
            .await?;
    let watch = watch_of(kitsu, &resolved, &args.episode);
    if args.writes_history() {
        super::play_sources_record::write_resolved(state, &watch, asked, args.card());
    }
    let version = played_version(args.version, resolved.played.which);
    let stream = &resolved.played.served.stream;
    // The row mark-watched reads the watch back from, under the play's
    // own key.
    crate::commands::play_resolution_cache::store(
        state,
        asked,
        &args.resolution_key(),
        &CachedResolution {
            upstream_url: stream.url.clone(),
            referer: stream.referer.clone().unwrap_or_default(),
            media_kind: MediaKind::Hls,
            show_id: watch.show_id.clone(),
            show_title: watch.title.clone(),
            resolved_slot: None,
            played: Some(watch.ep_no.clone()),
            former_episode: None,
            episode_unverified: false,
            subtitles: stream.subtitles.clone(),
            kitsu_id: None,
            versions: Vec::new(),
            version,
        },
    );
    let session = CreateSessionArgs {
        audio: crate::scraper::audio_track::Wanted::for_mode(&args.mode),
        upstream_url: stream.url.clone(),
        referer: stream.referer.clone().unwrap_or_default(),
        subtitles: stream.subtitles.clone(),
    };
    Ok(CreateSessionResponse {
        episode: Some(watch.ep_no),
        version,
        ..create_session_with_kind(state, &session, MediaKind::Hls)?
    })
}

/// The version that played: the one asked for when its copy served,
/// none when the numbered copy served in its place.
pub(crate) fn played_version(asked: Option<VersionKind>, which: Which) -> Option<VersionKind> {
    asked.filter(|_| which == Which::AsAsked)
}

#[cfg(test)]
#[path = "play_sources_test.rs"]
mod tests;
