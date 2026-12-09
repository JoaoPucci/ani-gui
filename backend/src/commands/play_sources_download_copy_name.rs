//! The name a download files a copy's episode under: the copy's tag on
//! a name for the uncensored copy, none for the standard, as the
//! released download named each copy by its source's title. Split from
//! [`super`] for the per-file complexity bar.

use crate::app::AppState;
use crate::commands::play_native_version_tag::{version_of, without_version_tag};
use crate::commands::play_native_versions::VersionKind;
use crate::sources::contract::ListedRow;

/// Whether hianime lists the show `kitsu` in two copies, as its check
/// last kept the show, in either audio. Unknown is no.
pub(super) fn listed_twice(state: &AppState, kitsu: &str) -> bool {
    !kitsu.is_empty()
        && ["sub", "dub"].into_iter().any(|mode| {
            crate::cache::meta_cache_get(
                &state.cache_pool,
                &crate::commands::availability::cache_key(kitsu, mode),
            )
            .ok()
            .flatten()
            .and_then(|body| {
                serde_json::from_str::<crate::commands::availability::AvailabilityResponse>(&body)
                    .ok()
            })
            .is_some_and(|row| row.versions.len() > 1)
        })
}

/// `name` as a file of the copy `filed` was served in is named: with
/// the copy's tag for the uncensored copy, as written when `name`
/// carries one already, else "(Uncensored)"; without one for the
/// standard copy. A file a source asked by number serves (no `filed`)
/// is the numbered copy: for a show hianime lists `twice`, the standard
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
/// served in: for the uncensored copy, the tagged names first. Each
/// gives the folder it names without its tag, so the first found would
/// otherwise end the search under a spelling of the tag the released
/// download did not use.
pub(super) fn in_order<'n>(names: &'n [String], filed: Option<&ListedRow>) -> Vec<&'n String> {
    let uncensored = filed.and_then(|row| row.copy) == Some(VersionKind::Uncensored);
    let (mut first, rest): (Vec<&String>, Vec<&String>) =
        names.iter().partition(|name| uncensored && tagged(name));
    first.extend(rest);
    first
}

/// Whether `name` carries the uncensored copy's tag, in any form.
fn tagged(name: &str) -> bool {
    version_of(name).1 == VersionKind::Uncensored
}
