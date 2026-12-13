//! A download in the video sources, one episode or each of a range:
//! every episode resolved through the same plan as a play
//! ([`crate::offer::play`]) and transferred as the released download
//! transfers it ([`super::download_episode_transfer`]).
//!
//! A range is one copy throughout. Its first episode is asked for in
//! the copy named, falling back to the numbered copy, and never served
//! in another; every episode after it is asked for in the copy the
//! first was served in ([`crate::offer::plan::range_after_first`]).
//! The range ends at an episode that copy does not have, with
//! [`AniError::EpisodeUnavailable`], as a released range ends at an
//! episode it cannot get; a dub range likewise ends at an episode with
//! no dub, with [`AniError::NoDub`].
//!
//! The files are named by the Kitsu entry, as the history is: its
//! catalogue title, and the episode in the app's own numbering. A
//! show a released version already downloaded keeps its place, found
//! by the names that version gave it ([`Filing`]): the show's title on
//! the source it played from, which only that source tells; the name
//! an earlier download found in the same folder; the titles of the
//! released history rows naming the entry. Only names tied to the
//! entry: a title of Kitsu's can be another show's name. Where one of
//! them names a folder or the episode's file already in the chosen
//! directory, the episode goes beside them under it, and the name is
//! kept for the show's later episodes in that directory.

use std::sync::Arc;

use crate::app::AppState;
use crate::commands::download::{DownloadArgs, DownloadProgress, DownloadResponse};
use crate::commands::download_place::RevealFolder;
use crate::error::{AniError, Result};
use crate::offer::plan::{range_after_first, Copies};
use crate::offer::SourcesOn;
use crate::scraper::provider::StreamSource;

use super::download_episode_transfer::Landed;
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
        class: crate::sources::RequestClass::ViewerPlay,
    };
    let range = super::download_range::episode_range(&args.episode);
    let episodes: Vec<String> = match range {
        Some((first, last)) => (first..=last).map(|n| n.to_string()).collect(),
        None => vec![args.episode.trim().to_string()],
    };
    let mut filing = Filing::new(state, kitsu, &dest);
    super::download::sweep_lock_leftovers(&dest).await;
    let mut visits = super::download::OldScratchVisits::default();
    drop(visits.visit(&dest));
    let mut reveal = RevealFolder::new(&dest);
    // A range is one copy throughout: its first episode in the copy
    // named, or the numbered copy it falls back to.
    let first_copies = if range.is_some() {
        Copies::KeepNumbered
    } else {
        Copies::FallBack
    };
    let (mut version, mut copies) = (copy_named(args.version), first_copies);
    // The file last downloaded, and the last episode it holds when it
    // holds more ([`crate::sources::joins`]).
    let mut held: Option<(u32, u32)> = None;
    // The file kept at the name of the episode before, found there, and
    // the last episode the file resolved for it holds: what it holds is
    // not known, so an episode in it is still asked for, and reported
    // included only when nothing has it apart.
    let mut unsure: Option<(u32, u32)> = None;
    for (i, episode) in episodes.iter().enumerate() {
        if let Some(line) = included(held, episode) {
            on_progress(DownloadProgress { line });
            continue;
        }
        if range.is_some() {
            on_progress(DownloadProgress {
                line: format!("Playing episode {episode}"),
            });
        }
        let wanted = request.wanted(episode, version.clone(), copies);
        let resolved = match crate::offer::play::resolve(state, on, &wanted, &mut |id| {
            on_progress(DownloadProgress {
                line: super::play_sources::still_downloading(id),
            });
        })
        .await
        {
            Ok(resolved) => resolved,
            Err(error) => {
                let line = included_when_none_has(unsure, episode, error)?;
                on_progress(DownloadProgress { line });
                continue;
            }
        };
        if i == 0 {
            (version, copies) = range_after_first(version.as_deref(), resolved.played.which);
        }
        let holding = holds(state, kitsu, &wanted.ask, &resolved);
        let filed = resolved.played.served.listed.as_ref();
        let place = filing.place(filed, &resolved.show.title, episode);
        drop(visits.visit(&place.dir));
        let stream = resolved.played.served.stream;
        let source = StreamSource {
            master_url: stream.url,
            referer: stream.referer,
            subtitles: stream.subtitles,
        };
        let landed = super::download_episode_transfer::transfer_episode(
            state,
            &source,
            &place,
            quality,
            &path_env,
            &args.mode,
            &mut on_progress,
        )
        .await?;
        // What the resolved file holds says nothing of a file found at
        // the name, which is the one kept.
        (held, unsure) = match landed {
            Landed::Fetched => (holding, None),
            Landed::AlreadyHere => (None, holding),
        };
        reveal.note(&place.dir);
    }
    Ok(DownloadResponse {
        dest_dir: reveal.folder().to_string_lossy().into_owned(),
    })
}

/// The report for `episode` of a range when the file downloaded last,
/// `held` as its first episode and the last it holds, holds it too:
/// the stable key `status.download.included`, the episode and the
/// episode whose file holds it.
fn included(held: Option<(u32, u32)>, episode: &str) -> Option<String> {
    let (first, last) = held?;
    let n: u32 = episode.parse().ok()?;
    (first < n && n <= last).then(|| format!("{INCLUDED} {n} {first}"))
}

/// The report for `episode` when its play failed with `error`: included
/// in the file kept at the name of the episode before, `unsure` as the
/// file resolved for it and the last it holds, when that file holds it
/// and nothing has it apart ([`super::play_sources::nothing_has`]).
/// Otherwise the failure, which ends the range.
fn included_when_none_has(
    unsure: Option<(u32, u32)>,
    episode: &str,
    error: AniError,
) -> Result<String> {
    if super::play_sources::nothing_has(&error) {
        if let Some(line) = included(unsure, episode) {
            return Ok(line);
        }
    }
    Err(error)
}

/// The key of a range's report that an episode is held by an earlier
/// episode's file, which was downloaded.
pub(crate) const INCLUDED: &str = "status.download.included";

/// The episode `resolved` served, and the last its file holds, when
/// the source that served it keeps it as holding more.
fn holds(
    state: &AppState,
    kitsu: &str,
    ask: &crate::sources::EpisodeAsk,
    resolved: &crate::offer::play::Resolved,
) -> Option<(u32, u32)> {
    let first = ask.number()?;
    let scope = crate::sources::facts::ShowScope::new(resolved.played.source, kitsu, ask.audio);
    crate::sources::joins::covers(&state.cache_pool, &scope, first).map(|last| (first, last))
}

#[path = "play_sources_download_filing.rs"]
mod filing;

#[cfg(test)]
use crate::sources::contract::ListedRow;
use filing::Filing;
#[cfg(test)]
use filing::{kept_name_key, place_among, place_for, released_titles};
#[cfg(test)]
use std::path::Path;

#[cfg(test)]
#[path = "play_sources_download_test.rs"]
mod tests;

#[cfg(all(test, unix))]
#[path = "play_sources_download_copies_test.rs"]
mod copies_tests;

#[cfg(test)]
#[path = "play_sources_download_joined_test.rs"]
mod joined_tests;
