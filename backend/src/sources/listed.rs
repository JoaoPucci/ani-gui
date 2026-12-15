//! The sources as the Settings list shows them, and the rule the
//! settings write holds whatever the page does.
//!
//! One row per source, in the order they are asked in: whether it is
//! switched on, whether its switch is locked, whether this build can
//! use it at all, and, switched off, the sources switched on whose own
//! list still points at its servers. Nothing here reads a file or a
//! clock: the list of switched-off labels, what this build can build
//! and the rest are handed in. [`usable_here`] reads the one of them
//! the app's state answers.
//!
//! **On.** A source is on when the settings file does not list it, or
//! when the rule that some source stays on keeps it
//! ([`super::switches::Switches::buildable`]): a hand-edited file that
//! switches off every source this build can build keeps the first of
//! them on, and its row says so.
//!
//! **Locked.** The one source switched on that this build can build
//! cannot be switched off, and its row says why. Whether it answers
//! does not count: a source that is on and not answering is on.
//!
//! **Refused.** A settings write that changes the list so that no
//! source this build can build is left on is refused ([`refused`]),
//! so the rule does not rest on the page. A write that leaves the list
//! as it was is never refused, so a file already written that way by
//! hand does not stop every other setting from being saved.

use super::registry::{settings::servers_listed, ORDER};
use super::switches::switches;
use super::SourceId;

/// A source's row in the Settings list.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Listed {
    /// The source.
    pub id: SourceId,
    /// Switched on: not listed as off, or kept on by the rule that
    /// some source stays on.
    pub on: bool,
    /// Its switch cannot be turned off.
    pub locked: bool,
    /// This build can build it.
    pub usable_here: bool,
    /// Switched off, the sources switched on whose own list points at
    /// its servers, in the order they are asked in. Empty while it is
    /// on.
    pub still_served_by: Vec<SourceId>,
}

/// The rows for a settings file listing `off` as switched off, on a
/// build that can build what `can_build` says.
#[must_use]
pub fn listed(off: &[String], can_build: impl Fn(SourceId) -> bool) -> Vec<Listed> {
    let switches = switches(off);
    let seated = switches.buildable(&can_build);
    // On as the file has it, or kept on: a file that lists every
    // source keeps one on, and that one is the first this build can
    // build, which is the one seated.
    let listed_off = |id: SourceId| off.iter().any(|label| label == id.label());
    let on = |id: SourceId| !listed_off(id) || seated.contains(&id);
    ORDER
        .iter()
        .map(|id| Listed {
            id: *id,
            on: on(*id),
            locked: seated == [*id],
            usable_here: can_build(*id),
            still_served_by: if on(*id) {
                Vec::new()
            } else {
                ORDER
                    .iter()
                    .copied()
                    .filter(|other| on(*other) && servers_listed(*other).contains(id))
                    .collect()
            },
        })
        .collect()
}

/// Whether a settings write that changes the list of switched-off
/// sources from `was` to `now` is refused, on a build that can build
/// what `can_build` says: it changes which sources are switched off,
/// and leaves none this build can build switched on, on a build that
/// can build one.
#[must_use]
pub fn refused(was: &[String], now: &[String], can_build: impl Fn(SourceId) -> bool) -> bool {
    let listed = |list: &[String], id: SourceId| list.iter().any(|label| label == id.label());
    let changed = ORDER.iter().any(|id| listed(was, *id) != listed(now, *id));
    let can: Vec<SourceId> = ORDER.iter().copied().filter(|id| can_build(*id)).collect();
    changed && !can.is_empty() && can.iter().all(|id| listed(now, *id))
}

/// Whether this build can build a source, as the offer seats them
/// ([`crate::offer::standing`]): the one input of the rows and the
/// refusal read from the app's state.
pub fn usable_here(state: &std::sync::Arc<crate::app::AppState>) -> impl Fn(SourceId) -> bool + '_ {
    move |id| super::registry::source(id, state).is_some()
}

#[cfg(test)]
#[path = "listed_test.rs"]
mod tests;

#[cfg(test)]
#[path = "listed_prop_test.rs"]
mod prop_tests;
