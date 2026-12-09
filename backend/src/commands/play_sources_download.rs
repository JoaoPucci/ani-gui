//! A download in the video sources, one episode or each of a range:
//! every episode resolved through the same plan as a play
//! ([`crate::offer::play`]) and transferred as the released download
//! transfers it ([`super::download_episode_transfer`]).
//!
//! A range asks every episode after the first for the copy the first
//! was served in ([`crate::offer::plan::range_after_first`]), so one
//! folder never mixes two copies.
//!
//! The files are named by the Kitsu entry, as the history is: its
//! catalogue title, and the episode in the app's own numbering. A
//! show a released version already downloaded keeps its place, found
//! by the names that version gave it ([`place_among`]): the show's
//! title on the source it played from, which only that source tells;
//! the titles of the released history rows naming the entry; the
//! catalogue titles the page passes. Where one of them names a folder
//! or the episode's file already in the chosen directory, the episode
//! goes beside them under it.

use std::path::Path;
use std::sync::Arc;

use crate::app::AppState;
use crate::commands::download::{DownloadArgs, DownloadProgress, DownloadResponse};
use crate::commands::download_place::{episode_place, holds_episode, EpisodePlace, RevealFolder};
use crate::error::{AniError, Result};
use crate::offer::plan::{range_after_first, Copies};
use crate::offer::SourcesOn;
use crate::scraper::provider::StreamSource;
use crate::sources::contract::FiledAs;

use super::play_sources::{copy_named, Request};

/// [`super::download::download_with_tools`] in the video sources,
/// with the tool-search PATH explicit.
///
/// # Errors
/// As the released download: no tool, no destination, an episode
/// nothing served, a failed transfer.
pub(crate) async fn download_with_tools<F>(
    state: &Arc<AppState>,
    on: SourcesOn,
    args: &DownloadArgs,
    path_env: &str,
    mut on_progress: F,
) -> Result<DownloadResponse>
where
    F: FnMut(DownloadProgress) + Send,
{
    let dest = super::download::resolve_dest(args)?;
    std::fs::create_dir_all(&dest).map_err(|_| AniError::Io)?;
    let path_env = super::download::tool_search_path(state, path_env);
    // Refused before any source is asked, as the released download is.
    if !super::download::a_download_tool_exists(&path_env) {
        return Err(AniError::FfmpegMissing);
    }
    let kitsu = args
        .kitsu_id
        .as_deref()
        .and_then(crate::history::kitsu_id_in)
        .unwrap_or_default();
    let locale = args.ordering_locale(&state.config_path);
    let quality = args
        .quality
        .as_deref()
        .unwrap_or(crate::scraper::hls::MASTER);
    let request = Request {
        kitsu,
        title: &args.title,
        aliases: &args.alt_titles,
        year: args.year,
        subtype: args.subtype.as_deref(),
        episode_count: args.episode_count,
        mode: &args.mode,
        caption: args.caption.as_deref(),
        locale: &locale,
        quality,
    };
    let range = super::download_range::episode_range(&args.episode);
    let episodes: Vec<String> = match range {
        Some((first, last)) => (first..=last).map(|n| n.to_string()).collect(),
        None => vec![args.episode.trim().to_string()],
    };
    // What the released versions may have filed the show under: their
    // rows' titles, then the catalogue's titles as the page gives them.
    let mut released = released_titles(state, kitsu);
    released.extend(
        std::iter::once(&args.title)
            .chain(&args.alt_titles)
            .cloned(),
    );
    super::download::sweep_lock_leftovers(&dest).await;
    let mut visits = super::download::OldScratchVisits::default();
    drop(visits.visit(&dest));
    let mut reveal = RevealFolder::new(&dest);
    let (mut version, mut copies) = (copy_named(args.version), Copies::FallBack);
    for (i, episode) in episodes.iter().enumerate() {
        if range.is_some() {
            on_progress(DownloadProgress {
                line: format!("Playing episode {episode}"),
            });
        }
        let wanted = request.wanted(episode, version.clone(), copies);
        let resolved = crate::offer::play::resolve(state, on, &wanted, &mut |id| {
            on_progress(DownloadProgress {
                line: super::play_sources::still_downloading(id),
            });
        })
        .await?;
        if i == 0 {
            (version, copies) = range_after_first(version.as_deref(), resolved.played.which);
        }
        let place = place_among(
            &dest,
            resolved.played.served.filed_as.as_ref(),
            &released,
            &resolved.show.title,
            episode,
        );
        drop(visits.visit(&place.dir));
        let stream = resolved.played.served.stream;
        let source = StreamSource {
            master_url: stream.url,
            referer: stream.referer,
            subtitles: stream.subtitles,
        };
        super::download_episode_transfer::transfer_episode(
            state,
            &source,
            &place,
            quality,
            &path_env,
            &args.mode,
            &mut on_progress,
        )
        .await?;
        reveal.note(&place.dir);
    }
    Ok(DownloadResponse {
        dest_dir: reveal.folder().to_string_lossy().into_owned(),
    })
}

/// The titles of the rows a released version wrote that name the
/// Kitsu entry `kitsu`, as the released app reads a row's entry
/// ([`crate::commands::history_claim::row_identity`]): the one it
/// records, or its show's mapping for a row from before rows recorded
/// one. They are the names its downloads of the show were filed under.
fn released_titles(state: &AppState, kitsu: &str) -> Vec<String> {
    let gone = crate::commands::history_claim::id_gone(state, kitsu).unwrap_or(false);
    crate::history::read_all(&state.history_path)
        .unwrap_or_default()
        .into_iter()
        .filter(|row| crate::history::neutral::kitsu_of(&row.id).is_none())
        .filter(|row| {
            crate::commands::history_claim::row_identity(state, row)
                .is_ok_and(|identity| identity.names(kitsu, gone))
        })
        .map(|row| row.title)
        .collect()
}

/// Where episode `episode` of a show goes in `chosen`: beside what a
/// released version filed under one of `released`, when the folder or
/// the episode's file is there; under the catalogue's `title`
/// otherwise.
pub(crate) fn place_for(
    chosen: &Path,
    released: &[String],
    title: &str,
    episode: &str,
) -> EpisodePlace {
    released
        .iter()
        .map(|old| episode_place(chosen, old, episode, None))
        .find(|place| filed_there(chosen, place))
        .unwrap_or_else(|| episode_place(chosen, title, episode, None))
}

/// Where episode `episode` of a show goes in `chosen`: beside what the
/// released versions filed as `filed`, when that is there; as
/// [`place_for`] gives otherwise.
pub(crate) fn place_among(
    chosen: &Path,
    filed: Option<&FiledAs>,
    released: &[String],
    title: &str,
    episode: &str,
) -> EpisodePlace {
    filed
        .map(|f| episode_place(chosen, &f.title, &f.episode, f.former.as_deref()))
        .filter(|place| filed_there(chosen, place))
        .unwrap_or_else(|| place_for(chosen, released, title, episode))
}

/// Whether a released version filed anything at `place`: the show's
/// folder is there, or the episode's file is.
fn filed_there(chosen: &Path, place: &EpisodePlace) -> bool {
    (place.dir != chosen && place.dir.is_dir()) || holds_episode(&place.dir, &place.stem)
}

#[cfg(test)]
#[path = "play_sources_download_test.rs"]
mod tests;
