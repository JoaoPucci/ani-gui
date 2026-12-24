//! What a source noted of one episode from every place it numbers a
//! show from, read whole or as a hole, now or as a reading of the
//! cache reads it ([`crate::cache::as_of`]). Split from
//! [`super`] so each file stays inside the complexity ratchet's
//! per-file bar.

use crate::cache::as_of::Reading;

use super::super::{Notes, ShowScope, SqlitePool, NOT_THERE_SECS};
use super::{prefix, within};

/// Whether `scope`'s source still has nothing for `episode` at `now`,
/// as it noted from any place it numbers the show from: what a page
/// that knows no place reads of a hole.
#[must_use]
pub fn not_there_anywhere(
    pool: &SqlitePool,
    scope: &ShowScope<'_>,
    episode: u32,
    now: u64,
) -> bool {
    not_there_read(&Reading::now(pool), scope, episode, now)
}

/// [`not_there_anywhere`] at `reading`'s moment, the rows read as
/// `reading` reads them: each note's "nothing there" lapses an hour
/// from when it was noted, and its row at its end, both noted in
/// `reading` ([`crate::cache::as_of`]).
#[must_use]
pub fn not_there_anywhere_in(reading: &Reading<'_>, scope: &ShowScope<'_>, episode: u32) -> bool {
    not_there_read(reading, scope, episode, reading.moment())
}

/// Whether a note `reading` reads says `scope`'s source has nothing
/// for `episode` at `now`, the moments that changes at noted in
/// `reading`.
fn not_there_read(reading: &Reading<'_>, scope: &ShowScope<'_>, episode: u32, now: u64) -> bool {
    let noted = anywhere_in(reading, scope, episode);
    for at in noted.iter().filter_map(|notes| notes.not_there_at) {
        reading.rests_on(at);
        reading.rests_on(at.saturating_add(NOT_THERE_SECS));
    }
    noted.iter().any(|notes| notes.not_there(now))
}

/// What `scope`'s source noted of `episode` from every place it
/// numbers the show from: what a page that knows no place reads. A row
/// past its lifetime, which a play no longer reads, or one that cannot
/// be read, is left out.
#[must_use]
pub fn anywhere(pool: &SqlitePool, scope: &ShowScope<'_>, episode: u32) -> Vec<Notes> {
    anywhere_in(&Reading::now(pool), scope, episode)
}

/// [`anywhere`], the rows read as `reading` reads them, each row's end
/// noted in `reading` ([`crate::cache::as_of`]).
#[must_use]
pub fn anywhere_in(reading: &Reading<'_>, scope: &ShowScope<'_>, episode: u32) -> Vec<Notes> {
    let (prefix, ending) = (prefix(scope), format!("e{episode}"));
    let of_episode =
        |key: &str| within(scope.kitsu_id, &prefix, key).is_some_and(|w| w.ends_with(&ending));
    reading
        .under(&prefix, of_episode)
        .into_iter()
        .filter_map(|kept| {
            let notes = serde_json::from_str::<Notes>(&kept.body).ok()?;
            reading.rests_on(kept.ends);
            Some(notes)
        })
        .collect()
}
