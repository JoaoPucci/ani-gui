//! The name a download files a copy's episode under: the copy's tag on
//! a name for the uncensored copy, none for the standard, as the
//! released download named each copy by its source's title. Split from
//! [`super`] for the per-file complexity bar.

use crate::app::AppState;
use crate::commands::play_native_version_tag::{version_of, without_version_tag};
use crate::commands::play_native_versions::VersionKind;
use crate::sources::contract::ListedRow;

/// Whether the source with a list of its own lists the show `kitsu` in
/// two copies, as its check last kept the show, in either audio, a row
/// past its window included: a show's copies do not change when its row
/// is due to be asked again. Unknown is no.
pub(super) fn listed_twice(state: &AppState, kitsu: &str) -> bool {
    !kitsu.is_empty()
        && ["sub", "dub"].into_iter().any(|mode| {
            crate::cache::meta_cache_row(
                &state.cache_pool,
                &crate::commands::availability::cache_key(kitsu, mode),
            )
            .ok()
            .flatten()
            .and_then(|row| {
                serde_json::from_str::<crate::commands::availability::AvailabilityResponse>(
                    &row.body,
                )
                .ok()
            })
            .is_some_and(|row| row.versions.len() > 1)
        })
}

/// `name` as a file of the copy `filed` was served in is named: with
/// the copy's tag for the uncensored copy, as written when `name`
/// carries one already, else "(Uncensored)"; without one for the
/// standard copy. A file a source asked by number serves (no `filed`)
/// is the numbered copy: for a show that source lists `twice`, the standard
/// one, and otherwise `name` is kept as written, as for a row of a show
/// its source lists once. The folder is the name without the tag either
/// way ([`crate::commands::download_place::episode_place`]).
pub(super) fn in_copy(name: &str, filed: Option<&ListedRow>, twice: bool) -> String {
    match filed.map(|row| row.copy) {
        Some(None) => name.to_string(),
        None if !twice => name.to_string(),
        Some(Some(VersionKind::Uncensored)) if tagged(name) => name.to_string(),
        Some(Some(VersionKind::Uncensored)) => {
            format!("{} (Uncensored)", without_version_tag(name))
        }
        None | Some(Some(VersionKind::Standard)) => without_version_tag(name),
    }
}

/// `names` in the order they are looked under for the copy `filed` was
/// served in. For the uncensored copy, each tagged name goes ahead of
/// the untagged names before it that give its folder: they name one
/// folder, so the first found would otherwise end the search under a
/// spelling of the tag the released download did not use. A name that
/// gives another folder keeps its place, so the folder found first
/// stays the show's. Two names give one folder as the platform tells
/// folders apart ([`FolderCase::HERE`]): on Windows, case aside.
pub(super) fn in_order<'n>(names: &'n [String], filed: Option<&ListedRow>) -> Vec<&'n String> {
    in_order_by(names, filed, FolderCase::HERE)
}

/// How a filesystem tells two folder names apart.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum FolderCase {
    /// Every difference counts.
    Exact,
    /// Letters that differ only in case name one folder.
    Folded,
}

impl FolderCase {
    /// The rule of the platform the app runs on.
    pub(super) const HERE: Self = if cfg!(windows) {
        Self::Folded
    } else {
        Self::Exact
    };

    /// The folder `name` gives ([`folder`]), as this rule tells it
    /// apart: under [`FolderCase::Folded`], each letter in its capital
    /// where that is one letter, so a letter whose capital is two
    /// ("ß") is kept and never matches them.
    fn folder(self, name: &str) -> String {
        let given = folder(name);
        match self {
            Self::Exact => given,
            Self::Folded => given.chars().map(capital).collect(),
        }
    }
}

/// `c` in its capital, when that is one letter; `c` otherwise.
fn capital(c: char) -> char {
    let mut upper = c.to_uppercase();
    match (upper.next(), upper.next()) {
        (Some(one), None) => one,
        _ => c,
    }
}

/// [`in_order`], folders told apart by `case`.
pub(super) fn in_order_by<'n>(
    names: &'n [String],
    filed: Option<&ListedRow>,
    case: FolderCase,
) -> Vec<&'n String> {
    let mut ordered: Vec<&String> = Vec::with_capacity(names.len());
    let uncensored = filed.and_then(|row| row.copy) == Some(VersionKind::Uncensored);
    for name in names {
        let at = ordered
            .iter()
            .position(|earlier| {
                uncensored
                    && tagged(name)
                    && !tagged(earlier)
                    && case.folder(earlier) == case.folder(name)
            })
            .unwrap_or(ordered.len());
        ordered.insert(at, name);
    }
    ordered
}

/// The show folder `name` gives: its text without the tag, file-safe
/// ([`crate::commands::download_folder_name::show_folder_name`]), or
/// that text itself for a name that gives none.
pub(super) fn folder(name: &str) -> String {
    let untagged = without_version_tag(name);
    crate::commands::download_folder_name::show_folder_name(&untagged).unwrap_or(untagged)
}

/// Whether `name` carries the uncensored copy's tag, in any form.
fn tagged(name: &str) -> bool {
    version_of(name).1 == VersionKind::Uncensored
}

#[cfg(test)]
#[path = "play_sources_download_copy_name_test.rs"]
mod tests;

#[cfg(test)]
#[path = "play_sources_download_copy_name_prop_test.rs"]
mod prop_tests;
