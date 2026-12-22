//! A download in the video sources, one episode or each of a range:
//! every episode resolved through the same plan as a play
//! ([`crate::offer::play`]) and transferred as the released download
//! transfers it ([`super::download_episode_transfer`]).
//!
//! A range is one copy throughout. Until an episode is served, each is
//! asked for in the copy named, falling back to the numbered copy, and
//! never served in another; every episode after the first served is
//! asked for in the copy that one was served in
//! ([`crate::offer::plan::range_after_first`]). An episode nothing has,
//! in the copy it is asked for and the range's audio, is skipped and
//! reported, and the range goes on (`included::range_report`), unless
//! a switched-on source keeps a file holding it after a first episode
//! before the range's own, and the source serving that first episode
//! keeps its file so: then that file is downloaded and the episode
//! reported included in it (`included::file_holding`). Any other
//! failure ends it. A range that skipped every episode fails with the failure its
//! first skipped episode met in the range.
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
    // A range is one copy throughout: until an episode is served, each
    // in the copy named, or the numbered copy it falls back to.
    let first_copies = if range.is_some() {
        Copies::KeepNumbered
    } else {
        Copies::FallBack
    };
    let (mut version, mut copies) = (copy_named(args.version), first_copies);
    // The file last downloaded, and the last episode it holds when it
    // holds more ([`crate::sources::joins`]).
    let mut held: Option<(u32, u32)> = None;
    // The file kept at the name of the episode before, found there and
    // not known to hold more, and the last episode the file resolved
    // for it holds: an episode in that is still asked for, and reported
    // missing when nothing has it apart.
    let mut unsure: Option<(u32, u32)> = None;
    // Whether an episode has been served: the first one served settles
    // the copy the rest of the range keeps. One the range skipped
    // settles nothing.
    let mut served_one = false;
    // The failure of the first episode the range skipped, which a range
    // that served none fails with.
    let mut first_skip: Option<AniError> = None;
    for episode in &episodes {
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
        let (wanted, resolved, inside) = match resolving(state, on, &wanted, &mut on_progress).await
        {
            Ok(resolved) => (wanted, resolved, None),
            Err(error) => {
                // An episode nothing has apart, inside a file a source
                // keeps as holding it after its own: that file, as a
                // range from its first episode takes it
                // ([`included::file_holding`]).
                // Only a first episode before the range's own: one in
                // the range was asked for in its turn.
                let file = range.and_then(|(start, _)| {
                    file_holding(
                        state,
                        on,
                        kitsu,
                        &args.mode,
                        version.as_deref(),
                        episode,
                        &error,
                    )
                    .filter(|first| *first < start)
                });
                let fell = match file {
                    // The dock keeps naming the episode asked for, which
                    // the file holds. The file served must hold it: the
                    // source serving its first may hold that alone. A
                    // play of it that fails leaves the episode reported
                    // as nothing has it.
                    Some(first) => {
                        let first = first.to_string();
                        let instead = request.wanted(&first, version.clone(), copies);
                        let got = resolving(state, on, &instead, &mut on_progress).await;
                        got.ok()
                            .filter(|resolved| {
                                included(holds(state, kitsu, &instead.ask, resolved), episode)
                                    .is_some()
                            })
                            .map(|resolved| (instead, resolved, first))
                    }
                    None => None,
                };
                if let Some((instead, resolved, first)) = fell {
                    (instead, resolved, Some((first, error)))
                } else {
                    // An episode nothing has is skipped, said, and the
                    // range goes on ([`included::range_report`]).
                    let kept = error.clone();
                    let line = range_report(range.is_some(), unsure, episode, error)?;
                    first_skip.get_or_insert(kept);
                    on_progress(DownloadProgress { line });
                    continue;
                }
            }
        };
        // The episode the file downloaded is filed under: its own, or
        // the first of the file that holds it.
        let filed_as = inside
            .as_ref()
            .map_or(episode.as_str(), |(first, _)| first.as_str());
        if !served_one {
            served_one = true;
            (version, copies) = range_after_first(version.as_deref(), resolved.played.which);
        }
        let holding = holds(state, kitsu, &wanted.ask, &resolved);
        let filed = resolved.played.served.listed.as_ref();
        let place = filing.place(filed, &resolved.show.title, filed_as)?;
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
        // the name, which is the one kept: that holds what the range
        // that fetched it kept.
        (held, unsure) = match landed {
            Landed::Fetched => {
                held::keep_held(state, &place, holding);
                (holding, None)
            }
            Landed::AlreadyHere => match held::held_at(state, &place) {
                Some(kept) => (Some(kept), None),
                None => (None, holding),
            },
        };
        reveal.note(&place.dir);
        // The episode the range asked for, inside the file downloaded:
        // included in it, or, the file found at the name not known to
        // hold it, missing from it.
        if let Some((_, error)) = inside {
            let line = match included(held, episode) {
                Some(line) => line,
                None => range_report(true, unsure, episode, error)?,
            };
            on_progress(DownloadProgress { line });
        }
    }
    // A range that skipped every episode it names has downloaded
    // nothing, and fails with the failure its first skipped episode met.
    if !served_one {
        return Err(first_skip.unwrap_or(AniError::EpisodeUnavailable));
    }
    Ok(DownloadResponse {
        dest_dir: reveal.folder().to_string_lossy().into_owned(),
    })
}

#[path = "play_sources_download_included.rs"]
mod included;
#[cfg(test)]
use included::INCLUDED;
use included::{file_holding, holds, included, range_report, resolving};
#[cfg(test)]
use included::{missing_when_none_has, UNAVAILABLE};

#[path = "play_sources_download_held.rs"]
mod held;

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
