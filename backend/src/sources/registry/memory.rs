//! Where what a source with a list of its own read is handed to be
//! kept: the source whose provider read it, and nobody else.
//!
//! The resolver's walks read a provider's listing and its server rows
//! and hand them on without knowing whose they are
//! ([`crate::commands::listing_tags::ListingSink::picked`]); this
//! names the source behind the provider, which keeps them in a memory
//! of its own. A provider with no source behind it, or a source that
//! keeps nothing, keeps nothing.

use crate::app::AppState;
use crate::commands::listing_picked::Picked;
use crate::offer::SourcesOn;
use crate::scraper::provider::ProviderId;

use super::{hianime, listing_provider, SourceId, ORDER};

/// The source asked through `provider`, when one is.
fn source_of(provider: ProviderId) -> Option<SourceId> {
    ORDER
        .iter()
        .copied()
        .find(|id| listing_provider(*id) == Some(provider))
}

/// Hand `picked`, read of the Kitsu entry `kitsu_id`, to the source
/// whose provider read it.
pub fn learn(state: &AppState, on: SourcesOn, kitsu_id: &str, picked: &Picked<'_>) {
    match source_of(picked.provider) {
        Some(SourceId::Hianime) => hianime::memory::learn(&state.cache_pool, on, kitsu_id, picked),
        Some(SourceId::Megaplay | SourceId::Zokoanime) | None => {}
    }
}
