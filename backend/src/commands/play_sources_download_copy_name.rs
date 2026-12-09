//! The name a download files a copy's episode under: the copy's tag on
//! a name for the uncensored copy, none for the standard, as the
//! released download named each copy by its source's title. Split from
//! [`super`] for the per-file complexity bar.

use std::path::Path;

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
/// stays the show's. Two names give one folder when their text does,
/// or when the filesystem of `chosen` finds one folder under both
/// ([`one_folder`]).
pub(super) fn in_order<'n>(
    names: &'n [String],
    filed: Option<&ListedRow>,
    chosen: &Path,
) -> Vec<&'n String> {
    in_order_by(names, filed, |a: &str, b: &str| {
        one_folder(&chosen.join(a), &chosen.join(b))
    })
}

/// Whether `a` and `b` are one folder on the filesystem that holds
/// them: both are there, and are the same folder. One that ignores
/// case finds a folder under a name differing only in case, and a link
/// is another name for the folder it leads to.
#[cfg(unix)]
pub(super) fn one_folder(a: &Path, b: &Path) -> bool {
    use std::os::unix::fs::MetadataExt;
    match (std::fs::metadata(a), std::fs::metadata(b)) {
        (Ok(a), Ok(b)) => a.is_dir() && b.is_dir() && a.dev() == b.dev() && a.ino() == b.ino(),
        _ => false,
    }
}

/// [`one_folder`] on Windows, whose standard library gives no folder's
/// identity: the path the system resolves each to, its letters in the
/// case the folder was made with.
#[cfg(windows)]
pub(super) fn one_folder(a: &Path, b: &Path) -> bool {
    match (std::fs::canonicalize(a), std::fs::canonicalize(b)) {
        (Ok(ra), Ok(rb)) => ra == rb && ra.is_dir(),
        _ => false,
    }
}

/// [`in_order`], `same` saying whether the folders two names give are
/// one beyond their text.
pub(super) fn in_order_by<'n>(
    names: &'n [String],
    filed: Option<&ListedRow>,
    same: impl Fn(&str, &str) -> bool,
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
                    && one_by_name_or_on_disk(earlier, name, &same)
            })
            .unwrap_or(ordered.len());
        ordered.insert(at, name);
    }
    ordered
}

/// Whether `a` and `b` give one folder: by their text, or as `same`
/// answers of the folders they give.
fn one_by_name_or_on_disk(a: &str, b: &str, same: impl Fn(&str, &str) -> bool) -> bool {
    let (a, b) = (folder(a), folder(b));
    a == b || same(&a, &b)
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
