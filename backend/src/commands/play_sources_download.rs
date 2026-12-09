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
//! by the names that version gave it ([`Filing`]): the show's title on
//! the source it played from, which only that source tells; the name
//! an earlier download found in the same folder; the titles of the
//! released history rows naming the entry. Only names tied to the
//! entry: a title of Kitsu's can be another show's name. Where one of
//! them names a folder or the episode's file already in the chosen
//! directory, the episode goes beside them under it, and the name is
//! kept for the show's later episodes in that directory.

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
    let mut filing = Filing::new(state, kitsu, &dest);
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
        let filed = resolved.played.served.filed_as.as_ref();
        let place = filing.place(filed, &resolved.show.title, episode);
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

/// Where a download's episodes go in the chosen folder, one after
/// another: beside what a released version filed, under the names
/// tied to the show, the one found first for the rest.
pub(crate) struct Filing<'a> {
    state: &'a AppState,
    kitsu: &'a str,
    chosen: &'a Path,
    /// Read at the first episode's placing, after its play has read
    /// Kitsu's entry: a stale "gone" mark that read takes would
    /// otherwise hide the released rows naming the entry.
    names: Option<Vec<String>>,
}

impl<'a> Filing<'a> {
    /// The filing of show `kitsu` in `chosen`, with the names
    /// [`filing_names`] gives.
    pub(crate) fn new(state: &'a AppState, kitsu: &'a str, chosen: &'a Path) -> Self {
        Self {
            state,
            kitsu,
            chosen,
            names: None,
        }
    }

    /// Where episode `episode` goes, `filed` as its source names it:
    /// beside what a released version filed, or under the catalogue's
    /// `title`. A name found is kept, and asked first from then on.
    pub(crate) fn place(
        &mut self,
        filed: Option<&FiledAs>,
        title: &str,
        episode: &str,
    ) -> EpisodePlace {
        let (state, kitsu, chosen) = (self.state, self.kitsu, self.chosen);
        let names = self
            .names
            .get_or_insert_with(|| filing_names(state, kitsu, chosen));
        let Some((name, place)) = filed_place(chosen, filed, names, episode) else {
            return episode_place(chosen, title, episode, None);
        };
        keep_name(state, kitsu, chosen, &name, title);
        // The rest of a range keeps the folder found.
        names.retain(|n| n != &name);
        names.insert(0, name);
        place
    }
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

#[cfg(test)]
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
    place_among(chosen, None, released, title, episode)
}

#[cfg(test)]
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
    filed_place(chosen, filed, released, episode).map_or_else(
        || episode_place(chosen, title, episode, None),
        |(_, place)| place,
    )
}

/// The name a released version filed episode `episode` of a show
/// under in `chosen`, and the place beside what it filed: `filed`
/// first, then each of `released`. `None` when nothing is there.
fn filed_place(
    chosen: &Path,
    filed: Option<&FiledAs>,
    released: &[String],
    episode: &str,
) -> Option<(String, EpisodePlace)> {
    let by_source = filed.map(|f| {
        let place = episode_place(chosen, &f.title, &f.episode, f.former.as_deref());
        (f.title.clone(), place)
    });
    by_source
        .into_iter()
        .chain(
            released
                .iter()
                .map(|old| (old.clone(), episode_place(chosen, old, episode, None))),
        )
        .find(|(_, place)| filed_there(chosen, place))
}

/// The names a released version may have filed the show `kitsu`
/// under in `chosen`, in the order they are looked for: the one a
/// download found there before, then the titles of the released rows
/// naming the entry. Only names tied to the entry: a title of Kitsu's
/// can be another show's name, and its folder that show's.
fn filing_names(state: &AppState, kitsu: &str, chosen: &Path) -> Vec<String> {
    let mut names: Vec<String> = kept_name(state, kitsu, chosen).into_iter().collect();
    names.extend(released_titles(state, kitsu));
    names
}

/// How long the name a download found is kept: a year, renewed by
/// each download that finds it.
const KEPT_NAME_SECS: u64 = 365 * 24 * 60 * 60;

/// The key the name kept for show `kitsu` in `chosen` lives under: the
/// folder as the filesystem resolves it, so one folder written two
/// ways (a trailing separator, a `.`, a link, another case on Windows)
/// is one key. As written, tidied, when it cannot be resolved.
fn kept_name_key(kitsu: &str, chosen: &Path) -> String {
    let folder = std::fs::canonicalize(chosen)
        .unwrap_or_else(|_| chosen.components().collect::<std::path::PathBuf>());
    format!(
        "{}{kitsu}:{}",
        crate::cache::families::DOWNLOAD_FILED,
        folder.display()
    )
}

/// The name an earlier download found the show `kitsu` filed under in
/// `chosen`.
fn kept_name(state: &AppState, kitsu: &str, chosen: &Path) -> Option<String> {
    crate::cache::meta_cache_get(&state.cache_pool, &kept_name_key(kitsu, chosen))
        .ok()
        .flatten()
}

/// Keep `name` as the one the show `kitsu` is filed under in
/// `chosen`, unless it is the catalogue's `title`, which every
/// download files under anyway.
fn keep_name(state: &AppState, kitsu: &str, chosen: &Path, name: &str, title: &str) {
    if kitsu.is_empty() || name == title {
        return;
    }
    let key = kept_name_key(kitsu, chosen);
    if let Err(error) = crate::cache::meta_cache_put(&state.cache_pool, &key, name, KEPT_NAME_SECS)
    {
        tracing::debug!(?error, "download: the folder's name was not kept");
    }
}

/// Whether a released version filed anything at `place`: the show's
/// folder is there, or the episode's file is.
fn filed_there(chosen: &Path, place: &EpisodePlace) -> bool {
    (place.dir != chosen && place.dir.is_dir()) || holds_episode(&place.dir, &place.stem)
}

#[cfg(test)]
#[path = "play_sources_download_test.rs"]
mod tests;
