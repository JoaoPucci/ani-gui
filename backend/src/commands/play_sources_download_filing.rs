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
        }
    }

    /// Where episode `episode` goes, `filed` as its source names it:
    /// beside what a released version filed, or under the catalogue's
    /// `title`. A name found is kept, and asked first from then on.
    pub(super) fn place(
        &mut self,
        filed: Option<&ListedRow>,
        title: &str,
        episode: &str,
    ) -> EpisodePlace {
        let (state, kitsu, chosen) = (self.state, self.kitsu, self.chosen);
        let names = self
            .names
            .get_or_insert_with(|| filing_names(state, kitsu, chosen));
        let Some((name, place)) = filed_place(chosen, filed, names, episode) else {
            return new_place(chosen, filed, title, episode);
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
pub(super) fn released_titles(state: &AppState, kitsu: &str) -> Vec<String> {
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
/// [`place_for`] gives otherwise.
pub(super) fn place_among(
    chosen: &Path,
    filed: Option<&ListedRow>,
    released: &[String],
    title: &str,
    episode: &str,
) -> EpisodePlace {
    filed_place(chosen, filed, released, episode).map_or_else(
        || new_place(chosen, filed, title, episode),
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
fn new_place(chosen: &Path, filed: Option<&ListedRow>, title: &str, episode: &str) -> EpisodePlace {
    let (episode, former) = served(filed, episode);
    episode_place(chosen, &in_copy(title, filed), &episode, former.as_deref())
}

/// `name` as a file of the copy `filed` was served in is named: with
/// the copy's tag for the uncensored copy, as written when `name`
/// carries one already, else "(Uncensored)"; without one for the
/// standard copy, and for a file a source asked by number serves, which
/// is the numbered copy. A row of a show its source lists once keeps
/// `name` as it is. The folder is the name without the tag either way
/// ([`episode_place`]).
fn in_copy(name: &str, filed: Option<&ListedRow>) -> String {
    use crate::commands::play_native_version_tag::{version_of, without_version_tag};
    use crate::commands::play_native_versions::VersionKind;
    match filed.map(|row| row.copy) {
        Some(None) => name.to_string(),
        Some(Some(VersionKind::Uncensored)) if version_of(name).1 == VersionKind::Uncensored => {
            name.to_string()
        }
        Some(Some(VersionKind::Uncensored)) => {
            format!("{} (Uncensored)", without_version_tag(name))
        }
        None | Some(Some(VersionKind::Standard)) => without_version_tag(name),
    }
}

/// The name a released version filed episode `episode` of a show
/// under in `chosen`, and the place beside what it filed: `filed`
/// first, then each of `released`. `None` when nothing is there. The
/// place is named for the episode served, after any file under the
/// number an earlier version gave it, and for the copy it was served
/// in ([`in_copy`]).
fn filed_place(
    chosen: &Path,
    filed: Option<&ListedRow>,
    released: &[String],
    episode: &str,
) -> Option<(String, EpisodePlace)> {
    let (served, former) = served(filed, episode);
    let by_source = filed.map(|f| {
        let place = episode_place(chosen, &f.title, &served, former.as_deref());
        (f.title.clone(), place)
    });
    by_source
        .into_iter()
        .chain(released.iter().map(|old| {
            let named = in_copy(old, filed);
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
fn filing_names(state: &AppState, kitsu: &str, chosen: &Path) -> Vec<String> {
    let mut names: Vec<String> = kept_name(state, kitsu, chosen).into_iter().collect();
    names.extend(released_titles(state, kitsu));
    names
}

/// Whether a released version filed anything at `place`: the show's
/// folder is there, or the episode's file is.
fn filed_there(chosen: &Path, place: &EpisodePlace) -> bool {
    (place.dir != chosen && place.dir.is_dir()) || holds_episode(&place.dir, &place.stem)
}
