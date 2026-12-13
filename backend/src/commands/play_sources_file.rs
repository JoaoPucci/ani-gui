//! What the file a sources play served holds, as the source that
//! served it keeps it ([`crate::sources::joins`]), and where Continue's
//! place in a later episode is played from it: split from
//! [`super`] for the per-file complexity bar.

use crate::cache::SqlitePool;
use crate::error::AniError;
use crate::offer::play::Resolved;
use crate::sources::facts::ShowScope;
use crate::sources::joins;
use crate::sources::{CopyServed, EpisodeAsk};

/// Whether `resolved` served the numbered copy's file: what the sources
/// keep of a file (`joins`) is kept of that copy alone, as the walk
/// notes it, so a file another copy served says nothing by it.
pub(crate) fn numbered_file(resolved: &Resolved) -> bool {
    resolved.played.served.copy_served(None) == CopyServed::Numbered
}

/// How far the file `resolved` served for `ask` goes, when its play can
/// say ([`joins::reaches`]), and where in it the last episode begins
/// when that is later than the one asked. Nothing of a file another
/// copy served ([`numbered_file`]).
pub(super) fn served(
    pool: &SqlitePool,
    kitsu: &str,
    ask: &EpisodeAsk,
    resolved: &Resolved,
) -> (Option<u32>, Option<u32>) {
    let Some(first) = ask.number().filter(|_| numbered_file(resolved)) else {
        return (None, None);
    };
    let scope = ShowScope::new(resolved.played.source, kitsu, ask.audio);
    let covers = joins::reaches(pool, &scope, first, resolved.played.alone);
    let split = covers
        .filter(|last| *last > first)
        .and_then(|_| {
            joins::kept(pool, &scope)
                .into_iter()
                .find(|join| join.first == first)
        })
        .map(|join| join.split);
    (covers, split)
}

/// The later episode `place` to play instead of the one `ask` names,
/// when the file `resolved` served holds that one alone, as its play
/// says: such a file does not hold the place. A file another copy
/// served ([`numbered_file`]) holds what that copy lists, which nothing
/// kept says reaches the place, so the place's own episode plays instead.
/// A file of the numbered copy that holds the place, or one its play
/// cannot say of, is played as asked.
pub(super) fn moved_to(
    pool: &SqlitePool,
    kitsu: &str,
    ask: &EpisodeAsk,
    resolved: &Resolved,
    place: Option<u32>,
) -> Option<u32> {
    let first = ask.number()?;
    let later = place.filter(|place| *place > first)?;
    if !numbered_file(resolved) {
        return Some(later);
    }
    let scope = ShowScope::new(resolved.played.source, kitsu, ask.audio);
    let reach = joins::reaches(pool, &scope, first, resolved.played.alone)?;
    (reach < later).then_some(later)
}

/// Whether `error`, from the play of the later episode instead, says
/// nothing has that episode in the audio asked: the file served is then
/// played as asked. Any other failure may pass, and fails the play.
pub(crate) fn nothing_has(error: &AniError) -> bool {
    matches!(error, AniError::EpisodeUnavailable | AniError::NoDub { .. })
}

#[cfg(test)]
#[path = "play_sources_file_test.rs"]
mod tests;
