//! Whether an availability row's positive was proved by a pick checked
//! as a walk now would check it. Split from [`super::availability`] for
//! the per-file complexity bar.
//!
//! With the direct route's flag on and the show's MyAnimeList id known,
//! hianime's pick is checked by the id and the genre screen stands
//! down, so a listing hianime files under Hentai can be the pick. With
//! the flag off the screen decides again, and a positive that pick
//! proved says nothing about a pick the screen would make: served, the
//! card would read available and the walk start from it, and the play
//! would then fail through the screen. The rule is the resolution
//! cache's ([`crate::commands::play_cache::cached_row_is_walked`]) for
//! the flag off. With the flag on a positive the screen proved stands.
//! For a show on the direct route, a walk that starts from it and finds
//! the id refusing goes on to the route; for a show with no id known,
//! the walk screens by genre as the row's did, and the row carries no
//! mark that tells it from one the screen proved with the flag off, so
//! refusing those would probe such a show on every read. A show off the
//! route with an id known — no count, a shared entry not explained, an
//! episode past the count — walks hianime alone with the id checking,
//! and such a row can name a pick the id refuses.

use super::availability::AvailabilityResponse;
use crate::app::AppState;

/// Whether a row with these facts is the word of a pick checked as a
/// walk with the flag `on` would check it: anything but a positive
/// checked by id while the flag is off.
#[must_use]
pub(crate) fn checked_as(available: bool, id_checked: bool, on: bool) -> bool {
    on || !(available && id_checked)
}

/// [`checked_as`] for `row` with the flag as it stands
/// ([`crate::direct_route::is_on`]).
#[must_use]
pub(crate) fn checked_as_now(state: &AppState, row: &AvailabilityResponse) -> bool {
    checked_as(
        row.available,
        row.id_checked,
        crate::direct_route::is_on(state),
    )
}

#[cfg(test)]
#[path = "availability_checked_prop_test.rs"]
mod prop_tests;
