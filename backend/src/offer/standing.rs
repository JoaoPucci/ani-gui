//! Which video sources the offer asks, and whether each can be asked
//! now.
//!
//! This is the one place the offer learns either. A source that is
//! switched off is not listed, and one that is down is listed as not
//! usable; what the offer does with each is the same whichever
//! reason put it there, so nothing past here can tell the two apart.
//!
//! Until the sources keep a record of their health and a list of the
//! ones a viewer switched off, every source this build has an
//! implementation of is switched on and usable.

use std::sync::Arc;

use super::merge::Standing;
use super::SourcesOn;
use crate::app::AppState;
use crate::sources::{registry, Source};

/// A source the offer asks, with whether it can be asked now.
#[derive(Clone)]
pub struct Seated {
    /// The source.
    pub source: Arc<dyn Source>,
    /// Whether it can be asked now.
    pub standing: Standing,
}

/// The sources that are switched on, in the order they are asked in,
/// each with its standing.
#[must_use]
pub fn seated(state: &Arc<AppState>, _on: SourcesOn) -> Vec<Seated> {
    registry::ORDER
        .iter()
        .filter_map(|id| registry::source(*id, state))
        .map(|source| Seated {
            source: Arc::from(source),
            standing: Standing::Usable,
        })
        .collect()
}

#[cfg(test)]
#[path = "standing_test.rs"]
mod tests;
