//! Where a download in the video sources files each episode: beside
//! what a released version filed, found by the names tied to the show
//! ([`Filing`]), or, where none of them names a folder or the episode's
//! file, under the catalogue's title. Split from [`super`] for the
//! per-file complexity bar.

use std::path::Path;

use crate::app::AppState;
use crate::commands::download_place::{episode_place, holds_episode, EpisodePlace};
use crate::sources::contract::ListedRow;

#[path = "play_sources_download_kept_name.rs"]
mod kept;

#[path = "play_sources_download_copy_name.rs"]
mod copy_name;
use copy_name::{in_copy, in_order, listed_twice};

#[cfg(test)]
pub(super) use kept::kept_name_key;
use kept::{keep_name, kept_name};

/// Where a download's episodes go in the chosen folder, one after
/// another: beside what a released version filed, under the names
/// tied to the show, the one found first for the rest.
pub(super) struct Filing<'a> {
    state: &'a AppState,
    kitsu: &'a str,
    chosen: &'a Path,
    /// Read at the first episode's placing, after its play has read
    /// Kitsu's entry: a stale "gone" mark that read takes would
    /// otherwise hide the released rows naming the entry.
    names: Option<Vec<String>>,
    /// Whether the source with a list of its own lists the show in two
    /// copies ([`listed_twice`]), read with the names: the first
    /// episode's play may have kept it.
    twice: Option<bool>,
}

impl<'a> Filing<'a> {
    /// The filing of show `kitsu` in `chosen`, whose names
    /// [`filing_names`] gives at the first placing.
    pub(super) fn new(state: &'a AppState, kitsu: &'a str, chosen: &'a Path) -> Self {
        Self {
            state,
            kitsu,
            chosen,
            names: None,
            twice: None,
        }
    }

    /// Where episode `episode` goes, `filed` as its source names it:
    /// beside what a released version filed, or under the catalogue's
    /// `title`. A name found is kept, and asked first from then on.
    ///
    /// # Errors
    /// None: a history out of reach is filed as no history
    /// ([`filing_names`]).
    pub(super) fn place(
        &mut self,
        filed: Option<&ListedRow>,
        title: &str,
        episode: &str,
    ) -> crate::error::Result<EpisodePlace> {
        let (state, kitsu, chosen) = (self.state, self.kitsu, self.chosen);
        let twice = *self.twice.get_or_insert_with(|| listed_twice(state, kitsu));
        if self.names.is_none() {
            self.names = Some(filing_names(state, kitsu, chosen)?);
        }
        let names = self.names.get_or_insert_with(Vec::new);
        let Some((name, place)) = filed_place(chosen, filed, names, episode, twice) else {
            return Ok(new_place(chosen, filed, title, episode, twice));
        };
        keep_name(state, kitsu, chosen, &name, title);
        // The rest of a range keeps the folder found.
        names.retain(|n| n != &name);
        names.insert(0, name);
        Ok(place)
    }
}

/// The titles of the rows a released version wrote that name the
/// Kitsu entry `kitsu`, as the released app reads a row's entry
/// ([`crate::commands::history_claim::row_identity`]): the one it
/// records, or its show's mapping for a row from before rows recorded
/// one. They are the names its downloads of the show were filed under.
///
/// # Errors
/// [`crate::error::AniError::Io`] when the history is there, or may be,
/// and cannot be read ([`crate::kept_file`]): read as no rows, the
/// download would be filed in a second folder beside the first.
pub(super) fn released_titles(state: &AppState, kitsu: &str) -> crate::error::Result<Vec<String>> {
    let gone = crate::commands::history_claim::id_gone(state, kitsu).unwrap_or(false);
    Ok(crate::history::read_all(&state.history_path)?
        .into_iter()
        .filter(|row| crate::history::neutral::kitsu_of(&row.id).is_none())
        .filter(|row| {
            crate::commands::history_claim::row_identity(state, row)
                .is_ok_and(|identity| identity.names(kitsu, gone))
        })
        .map(|row| row.title)
        .collect())
}

#[cfg(test)]
/// Where episode `episode` of a show goes in `chosen`: beside what a
/// released version filed under one of `released`, when the folder or
/// the episode's file is there; under the catalogue's `title`
/// otherwise.
pub(super) fn place_for(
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
/// [`place_for`] gives otherwise. Of a show not known to be listed in
/// two copies.
pub(super) fn place_among(
    chosen: &Path,
    filed: Option<&ListedRow>,
    released: &[String],
    title: &str,
    episode: &str,
) -> EpisodePlace {
    filed_place(chosen, filed, released, episode, false).map_or_else(
        || new_place(chosen, filed, title, episode, false),
        |(_, place)| place,
    )
}

/// The episode a download of `episode` names its file for, `filed` as
/// its source names it: the one served, and the number an earlier
/// version gave it, under which a file of it is looked for first.
fn served(filed: Option<&ListedRow>, episode: &str) -> (String, Option<String>) {
    filed.map_or_else(
        || (episode.to_string(), None),
        |row| (row.episode.clone(), row.former.clone()),
    )
}

/// Where episode `episode` goes under the catalogue's `title`, named for
/// the episode served and the copy it was served in.
fn new_place(
    chosen: &Path,
    filed: Option<&ListedRow>,
    title: &str,
    episode: &str,
    twice: bool,
) -> EpisodePlace {
    let (episode, former) = served(filed, episode);
    episode_place(
        chosen,
        &in_copy(title, filed, twice),
        &episode,
        former.as_deref(),
    )
}

/// The name a released version filed episode `episode` of a show
/// under in `chosen`, and the place beside what it filed: `filed`
/// first, then each of `released`. `None` when nothing is there. The
/// place is named for the episode served, after any file under the
/// number an earlier version gave it, and for the copy it was served
/// in ([`in_copy`]), `twice` saying whether the source with a list of
/// its own lists the show in two copies. The uncensored copy looks
/// under tagged names first ([`in_order`]).
fn filed_place(
    chosen: &Path,
    filed: Option<&ListedRow>,
    released: &[String],
    episode: &str,
    twice: bool,
) -> Option<(String, EpisodePlace)> {
    let (served, former) = served(filed, episode);
    let by_source = filed.map(|f| {
        let place = episode_place(chosen, &f.title, &served, former.as_deref());
        (f.title.clone(), place)
    });
    by_source
        .into_iter()
        .chain(in_order(released, filed, chosen).into_iter().map(|old| {
            let named = in_copy(old, filed, twice);
            let place = episode_place(chosen, &named, &served, former.as_deref());
            (old.clone(), place)
        }))
        .find(|(_, place)| filed_there(chosen, place))
}

/// The names a released version may have filed the show `kitsu`
/// under in `chosen`, in the order they are looked for: the one a
/// download found there before, then the titles of the released rows
/// naming the entry. Only names tied to the entry: a title of Kitsu's
/// can be another show's name, and its folder that show's.
///
/// A history out of reach names no released title: the download goes
/// ahead as for a show with no history, and the log says why.
///
/// # Errors
/// None: the shape the next change drops.
fn filing_names(state: &AppState, kitsu: &str, chosen: &Path) -> crate::error::Result<Vec<String>> {
    let mut names: Vec<String> = kept_name(state, kitsu, chosen).into_iter().collect();
    match released_titles(state, kitsu) {
        Ok(titles) => names.extend(titles),
        Err(error) => tracing::warn!(
            %error,
            "download filing: the history could not be read, filed as for a show with no history"
        ),
    }
    Ok(names)
}

/// Whether a released version filed anything at `place`: the show's
/// folder is there, or the episode's file is.
fn filed_there(chosen: &Path, place: &EpisodePlace) -> bool {
    (place.dir != chosen && place.dir.is_dir()) || holds_episode(&place.dir, &place.stem)
}
