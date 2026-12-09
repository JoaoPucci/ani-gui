//! The sources as a card's check asks them: each source asked by
//! tracker number reading its site's pages at that site's pace for
//! cards, and every other source as [`super::source`] builds it.

use std::sync::Arc;

use super::SourceId;
use crate::app::AppState;
use crate::foundation::witness::Witness;
use crate::sources::by_number::ByNumber;
use crate::sources::Source;

/// The source `id` as a card's check asks it: as [`super::source`] builds
/// it, but a source asked by tracker number reads its site's pages at
/// that site's pace for cards ([`crate::sources::by_number::pacer`]).
/// A source with a list of its own paces a card's check by its own
/// gate.
#[must_use]
pub fn card_source(id: SourceId, state: &Arc<AppState>) -> Option<Box<dyn Source>> {
    match id.descriptor().addressing {
        crate::sources::Addressing::ByOwnListing => super::source(id, state),
        crate::sources::Addressing::ByTrackerNumber => {
            paced(id, state).map(|source| Box::new(source) as Box<dyn Source>)
        }
    }
}

/// The source `id` as a witness for a card's check, paced as
/// [`card_source`] paces it. `None` for one with a list of its own.
#[must_use]
pub fn card_witness(id: SourceId, state: &Arc<AppState>) -> Option<Arc<dyn Witness>> {
    paced(id, state).map(|source| Arc::new(source) as Arc<dyn Witness>)
}

/// The source `id`, asked by tracker number, reading its site's pages
/// at the site's pace for cards.
fn paced(id: SourceId, state: &Arc<AppState>) -> Option<ByNumber> {
    if id.descriptor().addressing != crate::sources::Addressing::ByTrackerNumber {
        return None;
    }
    let pages = crate::sources::by_number::pacer::Paced::new(
        super::clients::pages_for(state, id)?,
        state.providers.pacer(id),
    );
    Some(ByNumber::new(
        id.descriptor(),
        Arc::new(pages),
        state.cache_pool.clone(),
    ))
}
