//! hianime as a video source.
//!
//! hianime has a list of shows of its own: a show is searched for
//! there by its titles and picked, and the episodes are the rows of
//! the listing found. That list is what the other sources lack, so
//! hianime brings what only a list carries: the label of a recap or
//! an extra episode, second copies of a show, shows with no
//! MyAnimeList number, and the reading that settles a show guessed
//! from a history row without asking the viewer.
//!
//! The client that reads its pages is
//! [`crate::scraper::hianime::HianimeClient`], which the resolver's
//! walks ask through the provider seam. As a video source it is
//! asked the same way: [`source`] is the released resolver for
//! hianime's provider behind the sources' contract
//! ([`ListingSource`]), so the picker, the gate on adult content and
//! the order its servers are tried in are the released ones, and the
//! row the released check keeps for a show is hianime's kept fact.

use std::sync::Arc;

use crate::app::AppState;
use crate::scraper::provider::ProviderId;
use crate::sources::listing::ListingSource;
use crate::sources::{Addressing, Brings, Descriptor, SourceId};

pub mod guess_settle;
pub mod memory;
pub mod memory_listing;
pub mod memory_play;
pub mod trusts;

/// What hianime says about itself.
pub static DESCRIPTOR: Descriptor = Descriptor {
    id: SourceId::Hianime,
    name: "hianime",
    sites: &["hianime.fm"],
    addressing: Addressing::ByOwnListing,
    brings: Brings {
        episodes: true,
        dub: true,
        extras: true,
        versions: true,
        unmapped_shows: true,
        subtitles: true,
        guess_settle: true,
    },
    trusts: trusts::TRUSTS,
};

/// hianime, as a source to ask.
#[must_use]
pub fn source(state: &Arc<AppState>) -> ListingSource {
    ListingSource::new(Arc::clone(state), &DESCRIPTOR, ProviderId::Hianime)
        .with_memory(Arc::new(memory_play::Remembered::new(Arc::clone(state))))
}

#[cfg(test)]
#[path = "descriptor_test.rs"]
mod tests;

#[cfg(test)]
#[path = "memory_learn_test.rs"]
mod memory_learn_tests;

#[cfg(test)]
#[path = "memory_play_test.rs"]
mod memory_play_tests;

#[cfg(test)]
#[path = "memory_forget_test.rs"]
mod memory_forget_tests;

#[cfg(test)]
#[path = "released_rows_test.rs"]
mod released_rows_tests;

#[cfg(test)]
#[path = "memory_embeds_test.rs"]
mod memory_embeds_tests;

#[cfg(test)]
#[path = "e2e_memory_test.rs"]
mod e2e_memory_tests;

#[cfg(test)]
#[path = "walk_unreached_test.rs"]
mod walk_unreached_tests;
