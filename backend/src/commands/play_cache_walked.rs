//! Whether a cached row was resolved as a walk now would resolve it —
//! split from `play_cache.rs` so each file stays inside the complexity
//! ratchet's per-file bar.

use super::cached_row_provider;
use crate::app::AppState;
use crate::commands::play_resolution_cache::CachedResolution;

/// Whether a cached row was resolved through a provider the state
/// walks, as a walk now would. A row naming another provider, or none —
/// a row from before the field — is not replayed: the play resolves
/// afresh and the fresh row replaces it. Nor is a row whose pick was
/// checked otherwise than a fresh pick would be ([`id_checked`]): with
/// the direct route's flag on, one the show's MyAnimeList id did not
/// check, which a fresh pick would be where the id is known; with it
/// off, one the id checked in the genre screen's place, which a fresh
/// pick would screen. A show with no id known pays a fresh resolve for
/// it while the flag is on, the cost of the opt-in replay alone.
pub(crate) fn cached_row_is_walked(state: &AppState, cached: &CachedResolution) -> bool {
    let checked_as_now = cached.id_checked == crate::direct_route::is_on(state);
    checked_as_now
        && cached_row_provider(cached)
            .is_some_and(|p| crate::direct_route::walked(state, None).contains(&p))
}

/// Whether a walk along `route` checked hianime's pick by the show's
/// MyAnimeList id: the flag on, and the id known — a placement whose
/// id read failed, was cut short, or had no Kitsu entry to read
/// leaves the pick to the genre screen. What a row the walk writes
/// records ([`CachedResolution::id_checked`]).
#[must_use]
pub(crate) fn id_checked(route: &crate::direct_route::Route) -> bool {
    route.on && route.mal.is_some()
}
