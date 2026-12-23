//! What a check reads a source with a list of its own against
//! ([`super`]): what each source asked by number is read to lack of
//! the first episode, and the lack its pages are read against.

use super::FIRST;
use crate::cache::SqlitePool;
use crate::offer::merge::{Facts, SourceView, Standing};
use crate::offer::standing::Seated;
use crate::sources::registry::embeds::Lacking;
use crate::sources::{notes, Addressing, Numbered, ShowQuery, SourceId};

/// What [`super::heeded`] reads the pages against.
pub(super) struct ToRead {
    /// Which of the views is the source with a list of its own.
    pub(super) listed: usize,
    /// Whether the pages speak for the whole show: it is one episode,
    /// and every source asked by number lacks it.
    pub(super) whole: bool,
    /// What each of them lacks.
    pub(super) lacking: Vec<Lacking>,
}

/// What `views`, what each of `seats` says of `show`, leave to read:
/// `None` unless a source with a list of its own that answered holds
/// something, every source asked by number (one at least) lacks the
/// first episode, and the show is known to have finished.
pub(super) fn to_read(
    pool: &SqlitePool,
    show: &ShowQuery,
    seats: &[&Seated],
    views: &[SourceView],
) -> Option<ToRead> {
    let listed = seats.iter().zip(views).position(|(seat, view)| {
        listing(seat) && view.standing != Standing::Silent && view.facts.held().is_some()
    })?;
    let mut lacks = Vec::new();
    for (seat, view) in seats.iter().zip(views) {
        if !listing(seat) {
            lacks.push((seat.source.descriptor().id, lack_of(view)?));
        }
    }
    if lacks.is_empty() || !notes::holds_for(pool, show) {
        return None;
    }
    let whole = one_episode(show) && lacks.iter().all(|(_, whole)| *whole);
    let lacking = lacks
        .iter()
        .filter_map(|(id, _)| lacking(show, *id))
        .collect();
    Some(ToRead {
        listed,
        whole,
        lacking,
    })
}

/// Whether `show` is one episode in all: the only show whose first
/// episode's rows speak for the whole of it. A source asked by number
/// tells "not carried" from that first episode, so for a longer show
/// its "no" may be that episode's alone.
pub(super) fn one_episode(show: &ShowQuery) -> bool {
    show.episode_count == Some(1)
}

/// Whether `seat` is a source with a list of its own.
fn listing(seat: &Seated) -> bool {
    seat.source.descriptor().addressing == Addressing::ByOwnListing
}

/// What a source asked by number seen as `view` lacks of the first
/// episode: the whole show (`Some(true)`), that episode alone
/// (`Some(false)`: it holds the show and, as far as it read, not that
/// episode), or nothing (`None`). A silent source, asked and not
/// answering, says nothing, whatever it kept.
fn lack_of(view: &SourceView) -> Option<bool> {
    if view.standing == Standing::Silent {
        return None;
    }
    match &view.facts {
        Facts::NotCarried => Some(true),
        Facts::Carried(held) if held.reach.is_some() && !held.holds(FIRST) => Some(false),
        _ => None,
    }
}

/// What `id`, asked by number, lacks of `show` when it lacks its first
/// episode: that episode, as the entry it asks the show by numbers it.
/// The pages read are the first episode's, so that is all a lack has
/// to cover, a lack of the whole show included. `None` for a show it
/// asks by no entry, or whose first episode is not its entry's.
pub(super) fn lacking(show: &ShowQuery, id: SourceId) -> Option<Lacking> {
    match show.numbered(FIRST) {
        Numbered::At { entry, episode } => Some(Lacking {
            source: id,
            entry,
            episode: Some(episode),
        }),
        _ => None,
    }
}

#[cfg(test)]
#[path = "embeds_prop_test.rs"]
mod prop_tests;
