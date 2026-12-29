//! Which video sources the offer asks, and whether each can be asked
//! now.
//!
//! This is the one place the offer learns either. A source that is
//! switched off is not listed, so nothing it kept is read, unless
//! every source this build can build is switched off: the first of
//! them is then kept on and listed. One that
//! is down is listed as not usable: it is asked nothing, and what it
//! kept is read and withheld, as for any source that cannot be asked.
//! What the answer then says of a source that cannot be asked is the
//! merge's rule ([`super::merge`]), and differs from what it says
//! with the source left out wherever that source's silence bears on
//! the answer.
//!
//! Switched off is the settings' list ([`crate::sources::switches`]),
//! read on each call so a change applies to the next question. Down
//! is the source's health ([`crate::sources::health`]): a source due a
//! trial is seated as usable, so the next thing a viewer does that
//! asks it is its trial. A card's check never runs one: it seats a
//! source due a trial as not usable ([`seated_for_cards`]).

use std::sync::Arc;

use super::merge::Standing;
use super::SourcesOn;
use crate::app::AppState;
use crate::foundation::witness::Witness;
use crate::sources::health;
use crate::sources::switches::switches;
use crate::sources::{registry, Source, SourceId};

/// How the registry builds a source, or a witness, for one use.
type Builder<T> = fn(SourceId, &Arc<AppState>) -> Option<T>;

/// A source the offer asks, with whether it can be asked now.
#[derive(Clone)]
pub struct Seated {
    /// The source.
    pub source: Arc<dyn Source>,
    /// Whether it can be asked now.
    pub standing: Standing,
}

/// The sources that are switched on, in the order they are asked in,
/// each with its standing. Only a source this build can build is
/// seated, and when every one it can build is switched off the first
/// of them is seated still ([`crate::sources::switches::Switches::buildable`]).
#[must_use]
pub fn seated(state: &Arc<AppState>, _on: SourcesOn) -> Vec<Seated> {
    seated_by(state, registry::source, false)
}

/// The sources switched on, each built by `build`, seated usable
/// when they can be asked now, a trial due counting as that unless
/// `no_trial`.
fn seated_by(
    state: &Arc<AppState>,
    build: Builder<Box<dyn Source>>,
    no_trial: bool,
) -> Vec<Seated> {
    let now = crate::sources::facts::now();
    let mut built: Vec<(SourceId, Box<dyn Source>)> = registry::ORDER
        .iter()
        .filter_map(|id| build(*id, state).map(|source| (*id, source)))
        .collect();
    let on = switches(&switched_off(state)).buildable(|id| built.iter().any(|(b, _)| *b == id));
    built.retain(|(id, _)| on.contains(id));
    built
        .into_iter()
        .map(|(id, source)| Seated {
            source: Arc::from(source),
            standing: standing_of(state, id, now, no_trial),
        })
        .collect()
}

/// The sources a card's check asks, as [`seated`] seats them for
/// anything else, but each asked by number through its site's pace
/// for cards ([`registry::card_source`]), and a source due a trial
/// seated as not usable: a card's check runs no trial.
#[must_use]
pub fn seated_for_cards(state: &Arc<AppState>, _on: SourcesOn) -> Vec<Seated> {
    seated_by(state, registry::card_source, true)
}

/// The witnesses a card's check asks for a shared entry's total, as
/// [`witnesses`] lists them, each at its site's pace for cards.
#[must_use]
pub fn card_witnesses(state: &Arc<AppState>, _on: SourcesOn) -> Vec<Arc<dyn Witness>> {
    witnesses_by(state, registry::card_witness, true)
}

/// The sources a play asks ([`super::run`]): those [`seated`] seats,
/// each with whether it can be asked now and whether it is down and
/// due a trial, which gives its first answer a shorter window.
#[must_use]
pub fn seats(state: &Arc<AppState>, on: SourcesOn) -> Vec<super::run::Seat> {
    let now = crate::sources::facts::now();
    seated(state, on)
        .into_iter()
        .map(|seated| {
            let id = seated.source.descriptor().id;
            super::run::Seat {
                usable: seated.standing == Standing::Usable,
                trial_due: health::standing(false, health::kept(&state.cache_pool, id), now)
                    == health::Standing::TrialDue,
                source: seated.source,
            }
        })
        .collect()
}

/// The sources asked by number that can witness how many episodes a
/// MyAnimeList entry holds: seated as [`seated`] seats them, usable,
/// in the order they are asked in.
#[must_use]
pub fn witnesses(state: &Arc<AppState>, _on: SourcesOn) -> Vec<Arc<dyn Witness>> {
    witnesses_by(state, registry::witness, false)
}

/// The witnesses switched on and usable, each built by `build`, a
/// trial due counting as usable unless `no_trial`.
fn witnesses_by(
    state: &Arc<AppState>,
    build: Builder<Arc<dyn Witness>>,
    no_trial: bool,
) -> Vec<Arc<dyn Witness>> {
    let now = crate::sources::facts::now();
    let on = switches(&switched_off(state)).buildable(|id| registry::source(id, state).is_some());
    on.into_iter()
        .filter(|id| standing_of(state, *id, now, no_trial) == Standing::Usable)
        .filter_map(|id| build(id, state))
        .collect()
}

/// The sources the settings list as switched off.
fn switched_off(state: &AppState) -> Vec<String> {
    crate::config::read_config(&state.config_path)
        .map(|config| config.sources_off)
        .unwrap_or_default()
}

/// Whether the source `id` can be asked now, as a check a viewer
/// waits on seats it: one down and resting cannot, one due a trial
/// can. Whether it is switched on is not read.
#[must_use]
pub fn askable(state: &AppState, id: SourceId) -> bool {
    standing_of(state, id, crate::sources::facts::now(), false) == Standing::Usable
}

/// Whether the switched-on source `id` can be asked at `now`: a
/// source due a trial can, unless `no_trial`.
fn standing_of(state: &AppState, id: SourceId, now: u64, no_trial: bool) -> Standing {
    match health::standing(false, health::kept(&state.cache_pool, id), now) {
        health::Standing::Usable => Standing::Usable,
        health::Standing::TrialDue if !no_trial => Standing::Usable,
        health::Standing::TrialDue | health::Standing::Unusable => Standing::Unusable,
    }
}

#[cfg(test)]
#[path = "standing_test.rs"]
mod tests;
