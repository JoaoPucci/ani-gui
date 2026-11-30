//! Which providers a play, a probe, a download or a hand-off walks for
//! one show, and in what order: the direct route first, behind its
//! rollout flag, when the show is placed on it.
//!
//! The direct route ([`crate::scraper::direct`]) asks the video hosts
//! for a show by its MyAnimeList id. It can answer only for a show
//! *placed* on it ([`place`]): one whose Kitsu entry gives a MyAnimeList
//! id — from Kitsu's mappings, or AniList's bridge where Kitsu has none
//! — whose episodes the tracker episode map files on that entry, and
//! whose episode count is known. Every other show walks the configured
//! order without it.
//!
//! [`DIRECT_ROUTE_FIRST`] off — the default, and every read failure —
//! the route is never placed and no walk asks it: the order is the
//! configured one without the direct route, and nothing is read to
//! decide that. On, a show placed on the route walks it first, then the
//! rest of the configured order, which keeps hianime as the fallback.

pub mod counts;
mod hosts_outcome;
mod place;
mod shared;

pub use place::{place, Placement};

use crate::app::AppState;
#[cfg(test)]
use crate::flags::Resolved;
use crate::flags::{FlagDecl, FlagKind};
use crate::scraper::direct::DirectShow;
use crate::scraper::gate::ScrapePriority;
use crate::scraper::provider::ProviderId;

/// The flag that walks the direct route first for a show placed on it.
pub const DIRECT_ROUTE_FIRST: FlagDecl = FlagDecl {
    name: "direct_route_first",
    kind: FlagKind::Rollout,
    safe_because: "on, a show placed on the route (its MyAnimeList id known, its count \
                   and filing settled, which placing asks the hosts of) is asked of \
                   the video hosts behind hianime directly, by that id, before hianime \
                   is searched; hianime stays \
                   behind it for every show and picks as it does off, and off is the \
                   build's own order, hianime alone",
};

/// How long a walk waits on its show's placement before it walks
/// without the direct route. Placement reads Kitsu, AniList and the
/// hosts (whether they carry the entry's last episode, or its total
/// when other Kitsu entries share it), one after another, each on a
/// client that allows a request half a minute; unbounded, a slow
/// service would hold the play before any provider is asked, outside
/// the walk's own [`RESOLVE_DEADLINE`]. Cut short, placement keeps no
/// verdict ([`place`]), so the next walk reads on from what this one
/// cached. A host read cut off mid-request records no outcome on the
/// route's gate, as any cancelled request records none: were it the
/// gate's half-open trial, the next trial waits out
/// [`HALF_OPEN_TRIAL_STALE`].
///
/// [`HALF_OPEN_TRIAL_STALE`]: crate::scraper::gate::HALF_OPEN_TRIAL_STALE
///
/// [`RESOLVE_DEADLINE`]: crate::commands::play_native_resolve::RESOLVE_DEADLINE
pub const PLACEMENT_BUDGET: std::time::Duration = std::time::Duration::from_secs(10);

/// The provider order for one show: `configured` as it stands when
/// the direct route is on and the show is `placed` on it, and without
/// the direct route otherwise. The configured order of the rest is
/// kept.
#[must_use]
pub fn routed_order(on: bool, configured: &[ProviderId], placed: bool) -> Vec<ProviderId> {
    configured
        .iter()
        .copied()
        .filter(|p| *p != ProviderId::Megaplay || (on && placed))
        .collect()
}

/// What a walk for one show runs against: the order, and the show the
/// direct route answers for when it is in that order.
#[derive(Debug, Clone, Default)]
pub struct Route {
    /// The providers asked, in order.
    pub order: Vec<ProviderId>,
    /// The show the direct route's client is built for; `Some` exactly
    /// when the direct route is in [`Self::order`].
    pub direct: Option<DirectShow>,
    /// Whether the flag was on for this walk: what it ends in is
    /// counted then ([`counts`]), and only then.
    pub on: bool,
}

impl Route {
    /// The configured order without the direct route: what every walk
    /// ran before the route existed, and what a walk with no Kitsu
    /// entry behind it runs.
    #[must_use]
    pub fn without_direct(state: &AppState) -> Self {
        Self {
            order: routed_order(false, state.providers.order(), false),
            direct: None,
            on: false,
        }
    }
}

/// The episode a walk that plays `episode` names to [`route_for`]: its
/// number when it is a whole one from 1, and past every listing when it
/// is anything else — an extra hianime lists between two episodes
/// ("3.5"), or a prologue numbered 0, which the direct route's listing,
/// numbered in whole episodes from 1, cannot name, so that walk goes
/// without it. `None` for no episode.
#[must_use]
pub fn upto_for(episode: &str) -> Option<u32> {
    let episode = episode.trim();
    if episode.is_empty() {
        return None;
    }
    Some(episode.parse().ok().filter(|n| *n > 0).unwrap_or(u32::MAX))
}

/// [`upto_for`] for a walk that names a version (`version_named`):
/// past every listing, since a version is one of hianime's copies of a
/// show and the direct route plays the entry's one copy, so that walk
/// goes without it.
#[must_use]
pub fn upto_for_version(episode: &str, version_named: bool) -> Option<u32> {
    if version_named {
        return Some(u32::MAX);
    }
    upto_for(episode)
}

/// The episode a range download from `first` to `last` names to
/// [`route_for`]: its last, or past every listing when it starts at a
/// prologue numbered 0, which the direct route's listing cannot name
/// ([`upto_for`]).
#[must_use]
pub fn upto_for_range(first: u32, last: u32) -> Option<u32> {
    Some(if first == 0 { u32::MAX } else { last })
}

/// The route a walk for the Kitsu entry `kitsu_id` runs, asked at
/// `priority` (the direct route's own host reads are paced at it), for
/// a play of episodes up to `upto` when it names one ([`upto_for`],
/// [`upto_for_range`]) — a
/// play past the count the direct route knows, or past the episode the
/// hosts confirmed the show's filing as far as, walks without it.
/// With the flag off — or the launch's flags not decided yet, which
/// reads as off — it is [`Route::without_direct`], and nothing is read;
/// with no entry, or a placement that outlasts [`PLACEMENT_BUDGET`],
/// the same order with the flag noted on.
pub async fn route_for(
    state: &AppState,
    kitsu_id: Option<&str>,
    priority: ScrapePriority,
    upto: Option<u32>,
) -> Route {
    let configured = state.providers.order();
    // The flags as they stand: a store the launch has not settled yet
    // reads at its defaults, off, so no walk waits on it.
    if !configured.contains(&ProviderId::Megaplay)
        || !state.flags.current().enabled(&DIRECT_ROUTE_FIRST)
    {
        return Route::without_direct(state);
    }
    let Some(kitsu_id) = kitsu_id.filter(|id| !id.is_empty()) else {
        return Route {
            on: true,
            ..Route::without_direct(state)
        };
    };
    let placed = tokio::time::timeout(PLACEMENT_BUDGET, place(state, kitsu_id, priority, upto));
    let Ok(placement) = placed.await else {
        tracing::debug!(kitsu_id, "direct route: placement outlasted its budget");
        return Route {
            on: true,
            ..Route::without_direct(state)
        };
    };
    Route {
        order: routed_order(true, configured, placement.show.is_some()),
        direct: placement.show,
        on: true,
    }
}

/// The providers whose verdicts stand for `kitsu_id`'s rows, read
/// without a request: the configured order, the direct route in it
/// only while the flag is on and — for a named show — unless the show's
/// last placement left it off the route ([`place::was_placed`]). A show
/// no placement has been kept for keeps the direct route ahead: nothing
/// says it is not the show's, so a miss from behind it is not served
/// until a walk has placed the show or not. With no show named, the
/// providers the launch walks at all. With the flag off nothing is
/// read.
#[must_use]
pub fn walked(state: &AppState, kitsu_id: Option<&str>) -> Vec<ProviderId> {
    let on = state.flags.current().enabled(&DIRECT_ROUTE_FIRST);
    let placed = on && kitsu_id.is_none_or(|id| place::was_placed(state, id) != Some(false));
    routed_order(on, state.providers.order(), placed)
}

/// Keep that `kitsu_id`'s last placement put it on the direct route, or
/// did not — the row [`walked`] reads, as a test sets it.
#[cfg(test)]
pub(crate) fn mark_placed(state: &AppState, kitsu_id: &str, placed: bool) {
    place::remember_placed(state, kitsu_id, placed);
}

/// The flag-matrix check with the direct route off: a placed show
/// walks hianime alone.
#[cfg(test)]
pub(crate) fn check_off(r: &Resolved) {
    let configured = [ProviderId::Megaplay, ProviderId::Hianime];
    assert_eq!(
        routed_order(r.enabled(&DIRECT_ROUTE_FIRST), &configured, true),
        [ProviderId::Hianime]
    );
}

/// The flag-matrix check with the direct route on: a placed show walks
/// the direct route, then hianime; an unplaced one, hianime alone.
#[cfg(test)]
pub(crate) fn check_on(r: &Resolved) {
    let configured = [ProviderId::Megaplay, ProviderId::Hianime];
    let on = r.enabled(&DIRECT_ROUTE_FIRST);
    assert_eq!(
        routed_order(on, &configured, true),
        [ProviderId::Megaplay, ProviderId::Hianime]
    );
    assert_eq!(routed_order(on, &configured, false), [ProviderId::Hianime]);
}

#[cfg(test)]
#[path = "direct_route_test.rs"]
mod tests;

#[cfg(test)]
#[path = "direct_route_prop_test.rs"]
mod prop_tests;
