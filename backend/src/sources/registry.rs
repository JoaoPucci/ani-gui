//! The video sources, in the one order they are asked in.
//!
//! The order is fixed in code: megaplay, then zokoanime, then hianime.
//! Nothing a user sets changes it, and it rests on a measurement like
//! any other trust ([`trusts::MEGAPLAY_FIRST`]). A source added later
//! is a directory of its own, a module line and a place in [`ORDER`]
//! here, and its descriptor, which does not compile until every trust
//! is chosen.
//!
//! This is also where the sources are named together, so it is where
//! the pieces that have to tell one from another live: the stable
//! labels ([`SourceId::label`]), which source is asked through the
//! resolver's provider seam ([`listing_provider`]), the order that
//! seam walks ([`legacy_walk`]), and the client each provider is
//! asked through ([`clients::client_for`]).

use std::sync::Arc;

use crate::app::AppState;
use crate::scraper::provider::ProviderId;

use super::by_number::ByNumber;
use super::trusts::{render, Line, Trust};
use super::{Descriptor, Source};
use crate::foundation::witness::Witness;

#[path = "hianime/mod.rs"]
pub mod hianime;
#[path = "megaplay/mod.rs"]
pub mod megaplay;
#[path = "zokoanime/mod.rs"]
pub mod zokoanime;

pub mod clients;
pub mod trusts;

/// A video source's stable id.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum SourceId {
    /// megaplay, asked by tracker number.
    Megaplay,
    /// zokoanime, asked by tracker number.
    Zokoanime,
    /// hianime, asked through its own list of shows.
    Hianime,
}

/// The sources in the order they are asked in. Fixed: nothing a user
/// sets moves a source.
pub const ORDER: &[SourceId] = &[SourceId::Megaplay, SourceId::Zokoanime, SourceId::Hianime];

/// The name the listing of trusts files the registry's own trusts
/// under. Never a source's label.
pub const NAME: &str = "registry";

impl SourceId {
    /// The source's label, lower-case and stable. The listing of
    /// trusts names a source by it. hianime's is the label rows are
    /// already stored under for it as a provider, which a test holds.
    /// The other two's facts are stored under theirs, so a label is
    /// never changed.
    #[must_use]
    pub const fn label(self) -> &'static str {
        match self {
            Self::Megaplay => "megaplay",
            Self::Zokoanime => "zokoanime",
            Self::Hianime => "hianime",
        }
    }

    /// The source `label` names, spelled exactly as [`Self::label`]
    /// writes it. `None` for anything else, a source this build does
    /// not know included.
    #[must_use]
    pub fn from_label(label: &str) -> Option<Self> {
        ORDER.iter().copied().find(|id| id.label() == label)
    }

    /// What the source says about itself.
    #[must_use]
    pub const fn descriptor(self) -> &'static Descriptor {
        match self {
            Self::Megaplay => &megaplay::DESCRIPTOR,
            Self::Zokoanime => &zokoanime::DESCRIPTOR,
            Self::Hianime => &hianime::DESCRIPTOR,
        }
    }

    /// Where the source stands in [`ORDER`], counted from zero.
    #[must_use]
    pub fn position(self) -> usize {
        ORDER
            .iter()
            .position(|id| *id == self)
            .unwrap_or(ORDER.len())
    }
}

/// Every source's descriptor, in the order the sources are asked in.
pub fn descriptors() -> impl Iterator<Item = &'static Descriptor> {
    ORDER.iter().map(|id| id.descriptor())
}

/// The provider a source is asked as through the resolver's provider
/// seam ([`crate::scraper::provider::Provider`]), for a source that
/// has a list of shows of its own to search. `None` for a source asked
/// by tracker number, which that seam has no place for.
#[must_use]
pub const fn listing_provider(id: SourceId) -> Option<ProviderId> {
    match id {
        SourceId::Hianime => Some(ProviderId::Hianime),
        SourceId::Megaplay | SourceId::Zokoanime => None,
    }
}

/// The source `id`, to ask. megaplay and zokoanime are each a source
/// asked by tracker number over their own site's pages
/// ([`clients::pages_for`]), and are not built when those cannot be
/// had: no transport resolves, or, in a test build, no test stood a
/// site in for them.
#[must_use]
pub fn source(id: SourceId, state: &Arc<AppState>) -> Option<Box<dyn Source>> {
    match id {
        SourceId::Hianime => Some(Box::new(hianime::source(state))),
        SourceId::Megaplay | SourceId::Zokoanime => {
            by_number(id, state).map(|source| Box::new(source) as Box<dyn Source>)
        }
    }
}

/// The source `id` as a witness for a MyAnimeList entry
/// ([`crate::foundation::witness`]): a source asked by tracker number,
/// built as [`source`] builds it. `None` for one with a list of its
/// own.
#[must_use]
pub fn witness(id: SourceId, state: &Arc<AppState>) -> Option<Arc<dyn Witness>> {
    by_number(id, state).map(|source| Arc::new(source) as Arc<dyn Witness>)
}

/// The source `id` as a card's check asks it: as [`source`] builds
/// it, but a source asked by tracker number reads its site's pages at
/// that site's pace for cards ([`crate::sources::by_number::pacer`]).
/// A source with a list of its own paces a card's check by its own
/// gate.
#[must_use]
pub fn card_source(id: SourceId, state: &Arc<AppState>) -> Option<Box<dyn Source>> {
    match id.descriptor().addressing {
        super::Addressing::ByOwnListing => source(id, state),
        super::Addressing::ByTrackerNumber => {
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
    if id.descriptor().addressing != super::Addressing::ByTrackerNumber {
        return None;
    }
    let pages = super::by_number::pacer::Paced::new(
        clients::pages_for(state, id)?,
        state.providers.pacer(id),
    );
    Some(ByNumber::new(
        id.descriptor(),
        Arc::new(pages),
        state.cache_pool.clone(),
    ))
}

/// The source `id`, asked by tracker number, when it is one.
fn by_number(id: SourceId, state: &Arc<AppState>) -> Option<ByNumber> {
    if id.descriptor().addressing != super::Addressing::ByTrackerNumber {
        return None;
    }
    let pages = clients::pages_for(state, id)?;
    Some(ByNumber::new(
        id.descriptor(),
        pages,
        state.cache_pool.clone(),
    ))
}

/// The providers the resolver's walks ask, in order: the
/// sources that have a provider behind them, as [`ORDER`] stands
/// them. This is the order a shipped build starts with
/// ([`crate::provider_set::ProviderSet::shipped`]).
#[must_use]
pub fn legacy_walk() -> Vec<ProviderId> {
    ORDER
        .iter()
        .filter_map(|id| listing_provider(*id))
        .collect()
}

/// The registry's own trusts, each under the name the listing gives
/// it: what the order itself rests on.
#[must_use]
pub const fn own_trusts() -> [(&'static str, &'static Trust); 1] {
    [("megaplay_first", &trusts::MEGAPLAY_FIRST)]
}

/// Every trust this build declares, one line each: each source's
/// checks in the order the sources are asked in, then the registry's
/// own.
#[must_use]
pub fn trust_lines() -> Vec<Line<'static>> {
    let mut lines = Vec::new();
    for descriptor in descriptors() {
        let source = descriptor.id.label();
        for (check, trust) in descriptor.trusts.checks() {
            lines.push(Line::of(source, check, trust));
        }
    }
    for (check, trust) in own_trusts() {
        lines.push(Line::of(NAME, check, trust));
    }
    lines
}

/// The listing of every trust this build declares, as `trusts.tsv`
/// is committed.
#[must_use]
pub fn listing() -> String {
    render(&trust_lines())
}

#[cfg(test)]
#[path = "registry_test.rs"]
mod tests;

#[cfg(test)]
#[path = "registry_prop_test.rs"]
mod prop_tests;

#[cfg(test)]
#[path = "registry_card_test.rs"]
mod card_tests;
