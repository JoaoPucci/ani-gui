//! Which video sources are switched on.
//!
//! The settings file keeps the sources a viewer switched off, as a
//! list of their labels ([`crate::config::Config::sources_off`]).
//! [`switches`] reads that list into a switch per source, and is the
//! one place that does. It holds two rules whatever the file says:
//!
//! - **Some source stays on.** A file that lists every source this
//!   build knows, written by hand, keeps the first in the order on,
//!   so there is never a state with nothing to ask.
//! - **A switch moves nothing.** A source switched off is left out of
//!   the order, and the rest keep theirs
//!   ([`crate::sources::registry::ORDER`]).
//!
//! A name this build does not know is ignored, spelled exactly as a
//! label is or not at all, so a file written by a later build, with a
//! source this one lacks, is read for the sources this one has.
//!
//! The switches are read only in the video sources' mode. With the
//! rollout switch off the list is not read, and every source the
//! released path asks is asked as before.

use super::registry::ORDER;
use super::SourceId;

/// A switch per source.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Switches {
    /// The sources switched off, in the order sources are asked in.
    off: Vec<SourceId>,
}

impl Switches {
    /// Whether `id` is switched on.
    #[must_use]
    pub fn is_on(&self, id: SourceId) -> bool {
        !self.off.contains(&id)
    }

    /// The sources switched on, in the order they are asked in. Never
    /// empty.
    #[must_use]
    pub fn on(&self) -> Vec<SourceId> {
        ORDER.iter().copied().filter(|id| self.is_on(*id)).collect()
    }
}

/// The switches a settings file's list of switched-off sources,
/// `listed`, comes to.
#[must_use]
pub fn switches(listed: &[String]) -> Switches {
    let named = |id: &&SourceId| listed.iter().any(|label| label == id.label());
    let mut off: Vec<SourceId> = ORDER.iter().filter(named).copied().collect();
    if off.len() == ORDER.len() {
        off.remove(0);
    }
    Switches { off }
}

#[cfg(test)]
#[path = "switches_test.rs"]
mod tests;

#[cfg(test)]
#[path = "switches_prop_test.rs"]
mod prop_tests;
