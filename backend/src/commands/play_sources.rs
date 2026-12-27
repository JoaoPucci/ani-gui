//! A play in the video sources: the switch is on, and the play names
//! a Kitsu entry ([`taken`]). The embedded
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
//! guessed Continue card's play streams its guess the same way, as a
//! guess session recorded on the card's own row
//! ([`super::play_sources_guess`]). A play with no Kitsu entry stays on
//! the released path.

use std::sync::Arc;

use crate::app::AppState;
use crate::commands::play::PlayArgs;
use crate::commands::play_native_versions::VersionKind;
use crate::commands::progress::ProgressLine;
use crate::commands::session::{create_session_with_kind, CreateSessionResponse};
use crate::error::Result;
use crate::offer::plan::Copies;
use crate::offer::play::Wanted;
use crate::offer::{Mode, SourcesOn};
use crate::proxy::MediaKind;
use crate::sources::registry::guess::Settle;
use crate::sources::{Audio, Budget, Captions, EpisodeAsk, RequestClass, SourceId};

use super::play_sources_guess::Guess;

/// The video sources' mode, when it takes a play naming `kitsu_id`:
/// the switch is on and the play names a Kitsu entry
/// ([`PlayArgs::sources_kitsu_id`] for a play's).
pub(crate) async fn taken(state: &AppState, kitsu_id: Option<&str>) -> Option<SourcesOn> {
    kitsu_id.and_then(crate::history::kitsu_id_in)?;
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
                    remembered: self.caption.map(str::to_string),
                    locale: self.locale.to_string(),
                },
                budget: Budget::default(),
            },
            copies,
            class: self.class,
            began: tokio::time::Instant::now(),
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

/// A play's session, with the last episode the file played covers when
/// the play can say ([`crate::sources::joins::reaches`]).
#[derive(Debug, Clone, serde::Serialize)]
pub struct Covered {
    /// The session of the play.
    #[serde(flatten)]
    pub session: CreateSessionResponse,
    /// The last episode the file covers, when the play can say: a
    /// join's last, what the player steps past and what finishing it
    /// marks watched; or the episode played, for a file found holding
    /// it alone, which the player steps onto the next from over
    /// another source's file that holds it.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub covers_to: Option<u32>,
    /// Where in the file its last episode begins, in seconds, when it
    /// covers more than the episode played.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub covers_split: Option<u32>,
}

/// The embedded player's play of `args` in the video sources, with
/// what the file played covers.
///
/// # Errors
/// [`crate::error::AniError::NotPlayableNow`],
/// [`crate::error::AniError::NoDub`] or
/// [`crate::error::AniError::EpisodeUnavailable`] when nothing served
/// it; what the session's creation fails with.
pub async fn played<F>(
    state: &Arc<AppState>,
    on: SourcesOn,
    args: &PlayArgs,
    on_progress: F,
) -> Result<Covered>
where
    F: FnMut(ProgressLine) + Send,
{
    played_at(state, on, args, None, on_progress).await
}

/// [`played`], for Continue resuming a place in episode `place`, later
/// than the one `args` asks for, inside the file it expects that one's
/// play to serve.
///
/// # Errors
/// As [`played`].
pub async fn played_at<F>(
    state: &Arc<AppState>,
    on: SourcesOn,
    args: &PlayArgs,
    place: Option<u32>,
    mut on_progress: F,
) -> Result<Covered>
where
    F: FnMut(ProgressLine) + Send,
{
    let kitsu = args.sources_kitsu_id().unwrap_or_default();
    let guess = Guess::of(args, kitsu);
    // A guessed card's play is no play of a page.
    let page = guess.is_none().then_some(kitsu);
    let asked = crate::history::guard::Asked::now(&state.history_path, page);
    // The quiet settle starts with the play, and is never waited for.
    let settle = guess.map(|g| g.settle(state, on, args, !args.prefetch));
    let begun = Begun {
        asked,
        guess,
        settle,
        began: tokio::time::Instant::now(),
    };
    played_since(state, on, args, place, begun, &mut on_progress).await
}

/// What a play began with, which the later episode it plays instead
/// carries on with: the history guard taken as it was asked (a removal
/// since keeps no row of it), and a guessed card's guess and the quiet
/// settle it started.
#[derive(Clone, Copy)]
struct Begun<'a> {
    asked: crate::history::guard::Asked<'a>,
    guess: Option<Guess<'a>>,
    settle: Option<Settle>,
    /// When the play was asked for.
    began: tokio::time::Instant,
}

/// [`played_at`], for a play begun as `begun` says.
async fn played_since<F>(
    state: &Arc<AppState>,
    on: SourcesOn,
    args: &PlayArgs,
    place: Option<u32>,
    begun: Begun<'_>,
    on_progress: &mut F,
) -> Result<Covered>
where
    F: FnMut(ProgressLine) + Send,
{
    let Begun {
        asked,
        guess,
        settle,
        began,
    } = begun;
    let kitsu = args.sources_kitsu_id().unwrap_or_default();
    let cfg = crate::config::read_config(&state.config_path).unwrap_or_default();
    let locale = args.locale.clone().unwrap_or(cfg.locale);
    let request = Request::of_play(args, kitsu, &locale);
    // The play's minute counts from when it was asked for, and the
    // later episode played instead carries on with it.
    let wanted = Wanted {
        began,
        ..request.wanted(&args.episode, copy_named(args.version), Copies::FallBack)
    };
    let (resolved, sample) = crate::offer::play::resolve_sampling(
        state,
        on,
        &wanted,
        &mut told_still_working(&mut *on_progress),
    )
    .await?;
    // Continue resuming a place in a later episode, inside the file it
    // expects this play to serve: a file of the episode asked for alone
    // does not hold the place, so the later episode is played instead,
    // and nothing is written of this one. When nothing has the later
    // episode in the audio asked ([`file::nothing_has`]), the file
    // served is played as asked; a play of it that fails otherwise
    // fails as any play does, since it may be there.
    if let Some(later) = file::moved_to(&state.cache_pool, kitsu, &wanted.ask, &resolved, place) {
        let args = PlayArgs {
            episode: later.to_string(),
            ..args.clone()
        };
        match Box::pin(played_since(state, on, &args, None, begun, on_progress)).await {
            Err(error) if file::nothing_has(&error) => {
                tracing::info!(%error, later, "nothing has the later episode; the file served is played");
            }
            played => return played,
        }
    }
    let watch = watch_for(state, (guess, kitsu), &resolved, &args.episode);
    let settle = guess.zip(settle).map(|(g, s)| g.answered(state, s));
    if args.writes_history() {
        match guess {
            Some(g) => g.write_resolved(state, &watch, asked, settle == Some(Settle::Settled)),
            None => super::play_sources_record::write_resolved(state, &watch, asked, args.card()),
        }
    }
    let version = played_version(args.version, &resolved.played);
    // The row mark-watched reads the watch back from.
    crate::commands::play_resolution_cache::store(
        state,
        asked,
        &kept_key(args, &watch),
        &kept_row(&watch, &resolved.played, version),
    );
    let session = session_args(&resolved.played, &args.mode);
    let (covers_to, covers_split) = file::served(&state.cache_pool, kitsu, &wanted.ask, &resolved);
    let answer = answered(
        create_session_with_kind(state, &session, MediaKind::Hls)?,
        watch,
        &resolved.played.served,
        version,
    );
    let answer = super::play_sources_guess::told(answer, settle);
    Ok(Covered {
        session: super::play_sources_dub_check::told_sampled(state, answer, sample),
        covers_to,
        covers_split,
    })
}

#[path = "play_sources_file.rs"]
mod file;
pub(crate) use file::{nothing_has, numbered_file};

#[path = "play_sources_kept.rs"]
mod kept;
#[cfg(test)]
use kept::watch_of;
pub(crate) use kept::{
    answered, kept_key, kept_row, marked_key, played_version, session_args, watch_for,
};

#[cfg(test)]
#[path = "play_sources_test.rs"]
mod tests;

#[cfg(test)]
#[path = "play_sources_deadline_test.rs"]
mod deadline_tests;
