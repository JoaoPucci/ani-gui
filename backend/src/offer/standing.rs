//! Which video sources the offer asks, and whether each can be asked
//! now.
//!
//! This is the one place the offer learns either. A source that is
//! switched off is not listed, so nothing it kept is read. One that
//! is down is listed as not usable: it is asked nothing, and what it
//! kept is read and withheld, as for any source that cannot be asked.
//! Even where it kept nothing they differ: episodes past what the
//! other sources reach are withheld as unreachable while a source is
//! down, since it may hold them, and as not hosted yet while it is
//! off; and a card's check, which asks no source by number, is left
//! unanswered. Only a viewer's check of a show the other sources
//! reach to its count is told the same of both.
//!
//! Switched off is the settings' list ([`crate::sources::switches`]),
//! read on each call so a change applies to the next question. Down
//! is the source's health ([`crate::sources::health`]): a source due a
//! trial is seated as usable, so the next thing a viewer does that
//! asks it is its trial. A card's check asks no source by number, so
//! it runs no trial.

use std::sync::Arc;

use super::merge::Standing;
use super::SourcesOn;
use crate::app::AppState;
use crate::foundation::witness::Witness;
use crate::sources::health;
use crate::sources::switches::switches;
use crate::sources::{registry, Source, SourceId};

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
    let now = crate::sources::facts::now();
    switched_on(state)
        .into_iter()
        .filter_map(|id| {
            let source = registry::source(id, state)?;
            Some(Seated {
                source: Arc::from(source),
                standing: standing_of(state, id, now),
            })
        })
        .collect()
}

/// The sources asked by number that can witness how many episodes a
/// MyAnimeList entry holds: switched on and usable, in the order they
/// are asked in.
#[must_use]
pub fn witnesses(state: &Arc<AppState>, _on: SourcesOn) -> Vec<Arc<dyn Witness>> {
    let now = crate::sources::facts::now();
    switched_on(state)
        .into_iter()
        .filter(|id| standing_of(state, *id, now) == Standing::Usable)
        .filter_map(|id| registry::witness(id, state))
        .collect()
}

/// The sources switched on, as the settings list them off.
fn switched_on(state: &AppState) -> Vec<SourceId> {
    let listed = crate::config::read_config(&state.config_path)
        .map(|config| config.sources_off)
        .unwrap_or_default();
    switches(&listed).on()
}

/// Whether the switched-on source `id` can be asked at `now`.
fn standing_of(state: &AppState, id: SourceId, now: u64) -> Standing {
    match health::standing(false, health::kept(&state.cache_pool, id), now) {
        health::Standing::Usable | health::Standing::TrialDue => Standing::Usable,
        health::Standing::Unusable => Standing::Unusable,
    }
}

#[cfg(test)]
#[path = "standing_test.rs"]
mod tests;
