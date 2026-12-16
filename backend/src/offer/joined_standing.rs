//! The joins a step reads, of those kept ([`super`]). Split from the
//! steps across joins so each file stays inside the complexity
//! ratchet's per-file bar.

use super::Join;

/// The joins a step reads, of `joins`: every one but a file holding a
/// later episode `alone` names, one a switched-on source is known to
/// hold on its own (`crate::offer::steps_joined`'s reading of it).
/// Stepping into such an episode lands on it, on its own; a file
/// whose later episodes nobody is known to hold alone is stepped past
/// and back onto, as the steps of [`super`] do.
#[must_use]
pub fn standing(joins: &[Join], alone: &[u32]) -> Vec<Join> {
    joins
        .iter()
        .filter(|join| !alone.iter().any(|n| join.first < *n && *n <= join.last))
        .copied()
        .collect()
}
