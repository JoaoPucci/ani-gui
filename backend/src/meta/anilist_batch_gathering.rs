//! One open lane's lookups not yet sent ([`super`]), and the place the
//! lane holds at the gate for them. Split from [`super`] so each file
//! stays inside the CRAP gate's per-file bar.

use tokio::time::Instant;

use super::Reply;
use crate::meta::anilist_batch::Want;
use crate::meta::anilist_gate::Place;

/// One open lane's lookups not yet sent.
pub(super) struct Gathering<T> {
    pub(super) pending: Vec<(Want, Reply<T>)>,
    /// Waiting for the gate's turn rather than for its window. A lookup
    /// Kitsu maps to AniList alone does not join it: its page goes only
    /// once the MAL page has answered, later than it would have alone.
    pub(super) held: bool,
    /// When the last lookup joined: a held batch waits no longer than
    /// that lookup's own wait would have let it.
    pub(super) last_join: Instant,
    /// The lane's place in the gate's queue while it holds lookups,
    /// gathering or held for a turn: lookups in a lane are waiting for
    /// their turn, so no retry or spare request takes it ahead of them.
    /// None for a lane of lookups that stand back themselves.
    pub(super) place: Option<Place>,
}

impl<T> Gathering<T> {
    pub(super) fn new(pending: Vec<(Want, Reply<T>)>, held: bool, place: Option<Place>) -> Self {
        Self {
            pending,
            held,
            last_join: Instant::now(),
            place,
        }
    }

    pub(super) fn join(
        &mut self,
        want: Want,
        reply: Reply<T>,
        place: impl FnOnce() -> Option<Place>,
    ) {
        self.pending.push((want, reply));
        self.last_join = Instant::now();
        if self.place.is_none() {
            self.place = place();
        }
    }
}
