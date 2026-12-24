//! A hole read across every place a source numbers a show from
//! ([`super`]). Split from the notes so each file stays inside the
//! complexity ratchet's per-file bar.

use crate::cache::as_of::Reading;

use super::{Notes, ShowScope, SqlitePool, NOT_THERE_SECS};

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

/// The episodes, from 1 to `upto`, that `scope`'s source still has
/// nothing for at `now`, as it noted them from any place it numbers
/// the show from, in order and each once: what the check reads of a
/// source's holes, in one pass over its rows rather than one per
/// episode.
#[must_use]
pub fn not_there_upto(pool: &SqlitePool, scope: &ShowScope<'_>, upto: u32, now: u64) -> Vec<u32> {
    let mut episodes: Vec<u32> = rows(pool, scope)
        .filter_map(|(within, notes)| {
            let episode = within.rsplit_once('e')?.1.parse::<u32>().ok()?;
            ((1..=upto).contains(&episode) && notes.not_there(now)).then_some(episode)
        })
        .collect();
    episodes.sort_unstable();
    episodes.dedup();
    episodes
}

/// The key every note row of `scope`'s source in its audio starts
/// with.
fn prefix(scope: &ShowScope<'_>) -> String {
    format!(
        "{}{}:{}:",
        crate::cache::families::SOURCE_NOTE,
        scope.source.label(),
        scope.audio.mode()
    )
}

/// Where in the show `kitsu_id` names the note row under `key` is
/// (the place a source numbers from, and the episode), when it is a
/// row of that show under `prefix`.
fn within(kitsu_id: &str, prefix: &str, key: &str) -> Option<String> {
    let rest = key.get(prefix.len()..)?.strip_suffix(kitsu_id)?;
    Some(rest.strip_suffix(':')?.to_string())
}

/// Every note row of `scope`'s show, by where in the show it is (the
/// place a source numbers from, and the episode), that can be read.
fn rows(pool: &SqlitePool, scope: &ShowScope<'_>) -> impl Iterator<Item = (String, Notes)> {
    let (prefix, kitsu) = (prefix(scope), scope.kitsu_id.to_string());
    crate::cache::meta_cache_list_prefix(pool, &prefix)
        .unwrap_or_default()
        .into_iter()
        .filter_map(move |(key, body)| {
            let within = within(&kitsu, &prefix, &key)?;
            let notes = serde_json::from_str::<Notes>(&body).ok()?;
            Some((within, notes))
        })
}

/// `scope`'s source has `episode` now: its "not there" is dropped at
/// every place it numbers the show from, as every place's is read by
/// the checks ([`not_there_upto`]), not only at the one it was asked at.
pub fn note_there_anywhere(pool: &SqlitePool, scope: &ShowScope<'_>, episode: u32) {
    let ending = format!("e{episode}");
    for (within, notes) in rows(pool, scope) {
        if let (Some(at), Some(_)) = (within.strip_suffix(&ending), notes.not_there_at) {
            super::note_there_at(pool, scope, at, episode);
        }
    }
}

/// Whether a note row changed from `was` to `now` in what the steps
/// route reads of it: its hole, or its file's length
/// (`crate::offer::steps_joined`). A hole is read as standing or not,
/// so it moves when it appears or goes, judged at the newer note's time
/// (or the dropped one's): a hole noted again while its note still
/// answers is the same hole, and moves nothing.
#[must_use]
pub fn steps_read_moved(was: &Notes, now: &Notes) -> bool {
    let at = now.not_there_at.or(was.not_there_at);
    let hole = |notes: &Notes| at.is_some_and(|at| notes.not_there(at));
    hole(was) != hole(now) || was.length_secs != now.length_secs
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
    reading
        .under(&prefix)
        .into_iter()
        .filter(|kept| {
            within(scope.kitsu_id, &prefix, &kept.key).is_some_and(|w| w.ends_with(&ending))
        })
        .filter_map(|kept| {
            let notes = serde_json::from_str::<Notes>(&kept.body).ok()?;
            reading.rests_on(kept.ends);
            Some(notes)
        })
        .collect()
}
