//! The episodes inside a kept joined file that a switched-on source
//! is known to hold on its own, as the steps route reads them
//! ([`super`]). Split from the route's reading so each file stays
//! inside the complexity ratchet's per-file bar.
//!
//! A step from an extra into such an episode lands on it, Back from
//! the episode after the file goes to it, and Continue, Play, "Switch
//! to it now" and the picker's Continue open it on its own
//! ([`crate::offer::joined::standing`]). Where nobody is known to hold
//! it alone, they go past the file, or back onto it, as before.
//!
//! Known means one of two facts a switched-on source left, in the
//! audio asked, of the numbered copy's files:
//!
//! 1. its file at the episode before was as long as both episodes, and
//!    it said it has the episode beside it, so that file holds its own
//!    episode alone ([`crate::sources::joins::held_alone`]);
//! 2. its file at the episode was measured near Kitsu's length of the
//!    episode ([`crate::offer::length_check::far`]), with that length
//!    in the pages the app keeps of the show's episodes, the note and
//!    the page both within their lifetimes.
//!
//! Neither counts while the source notes, within the hour such a note
//! answers for, that it has nothing at the episode.
//!
//! A source that lists the episode but whose file was never measured
//! does not count: a listing says a file is there, not what it holds.

use std::sync::Arc;

use super::{audio_of, Join, ShowAsk};
use crate::app::AppState;
use crate::cache::as_of::Reading;
use crate::cache::SqlitePool;
use crate::sources::facts::ShowScope;
use crate::sources::{joins, notes};

/// The later episodes of `kept`, the joined files the switched-on
/// sources `seated` keep for the show `asked` names, that one of them
/// is known to hold on its own, in the audio `asked` names. None for
/// an ask naming no show, or a copy other than the numbered one.
#[must_use]
pub fn alone_for(
    (state, reading): (&Arc<AppState>, &Reading<'_>),
    seated: &[super::super::super::standing::Seated],
    asked: &ShowAsk,
    kept: &[Join],
) -> Vec<u32> {
    let Some(kitsu) = asked.kept_show() else {
        return Vec::new();
    };
    let (pool, audio) = (&state.cache_pool, audio_of(asked));
    let now = crate::sources::facts::now();
    // Only for a show known to have finished does a note hold anything
    // ([`notes::holds_kept`]).
    let held = notes::holds_kept_in(reading, kitsu, None);
    kept.iter()
        .flat_map(|join| join.first + 1..=join.last)
        .filter(|&episode| {
            let minutes = crate::foundation::kept_length_minutes(pool, kitsu, episode);
            seated.iter().any(|seat| {
                let scope = ShowScope::new(seat.source.descriptor().id, kitsu, audio);
                // A source that noted since, within the hour such a
                // note answers for, that it has nothing at the episode
                // holds nothing there, whatever it was found to hold.
                !(held && notes::not_there_anywhere(pool, &scope, episode, now))
                    && (joins::held_alone(pool, &scope, episode - 1)
                        || minutes.is_some_and(|m| measured_alone(pool, &scope, episode, m)))
            })
        })
        .collect()
}

/// Whether `scope`'s source measured its file at `episode` near
/// Kitsu's length of `minutes`.
fn measured_alone(pool: &SqlitePool, scope: &ShowScope<'_>, episode: u32, minutes: u32) -> bool {
    notes::anywhere(pool, scope, episode).iter().any(|noted| {
        noted
            .length()
            .is_some_and(|secs| !crate::offer::length_check::far(secs, minutes))
    })
}
