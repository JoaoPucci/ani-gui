//! The video sources, in the one order they are asked in.
//!
//! The order is fixed in code: megaplay, then zokoanime, then hianime.
//! Nothing a user sets changes it, and it rests on a measurement like
//! any other trust ([`own_trusts`]). A source added later
//! is a directory of its own, a module line and a place in [`ORDER`]
//! here, and its descriptor, which does not compile until every trust
//! is chosen.
//!
//! This is also the one place outside a source's own directory that
//! names a source, so it is where the pieces that have to name one
//! live: the stable labels ([`SourceId::label`]), which source is
//! asked through the resolver's provider seam
//! ([`listing_provider`]), and the order that seam walks today
//! ([`legacy_walk`]).

use crate::scraper::provider::ProviderId;

use super::trusts::{Evidence, Line, Trust, Trusts};
use super::{Addressing, Brings, Descriptor};

#[path = "hianime/mod.rs"]
pub mod hianime;
#[path = "megaplay/mod.rs"]
pub mod megaplay;
#[path = "zokoanime/mod.rs"]
pub mod zokoanime;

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

/// The sources in the order they are asked in. Fixed: a setting may
/// switch a source off, and never moves one.
pub const ORDER: &[SourceId] = &[];

/// The name the listing of trusts files the registry's own trusts
/// under. Never a source's label.
pub const NAME: &str = "";

/// Stands in until the sources declare themselves: no name, no site,
/// nothing brought.
static UNDECLARED: Descriptor = Descriptor {
    id: SourceId::Megaplay,
    name: "",
    sites: &[],
    addressing: Addressing::ByOwnListing,
    brings: Brings {
        episodes: false,
        dub: false,
        extras: false,
        versions: false,
        unmapped_shows: false,
        subtitles: false,
        guess_settle: false,
    },
    trusts: Trusts {
        dub_same_as_sub: Trust::Checked { because: NOTHING },
        length: Trust::Checked { because: NOTHING },
    },
};

const NOTHING: Evidence = Evidence {
    study: "",
    sample: "",
    measured_on: "",
};

impl SourceId {
    /// The label stored rows, settings and diagnostics name the
    /// source by. Lower-case, stable, never shown as it is.
    #[must_use]
    pub const fn label(self) -> &'static str {
        let _ = self;
        ""
    }

    /// The source `label` names, spelled exactly as [`Self::label`]
    /// writes it. `None` for anything else, a source this build does
    /// not know included.
    #[must_use]
    pub fn from_label(label: &str) -> Option<Self> {
        let _ = label;
        None
    }

    /// What the source says about itself.
    #[must_use]
    pub const fn descriptor(self) -> &'static Descriptor {
        let _ = self;
        &UNDECLARED
    }

    /// Where the source stands in [`ORDER`], counted from zero.
    #[must_use]
    pub fn position(self) -> usize {
        let _ = self;
        usize::MAX
    }
}

/// Every source's descriptor, in the order the sources are asked in.
pub fn descriptors() -> impl Iterator<Item = &'static Descriptor> {
    std::iter::empty()
}

/// The provider a source is asked as through the resolver's provider
/// seam ([`crate::scraper::provider::Provider`]), for a source that
/// has a list of shows of its own to search. `None` for a source asked
/// by tracker number, which that seam has no place for.
#[must_use]
pub const fn listing_provider(id: SourceId) -> Option<ProviderId> {
    let _ = id;
    None
}

/// The providers the resolver's walks ask today, in order: the
/// sources that have a provider behind them, as [`ORDER`] stands
/// them. This is the order a shipped build starts with
/// ([`crate::provider_set::ProviderSet::shipped`]).
#[must_use]
pub fn legacy_walk() -> Vec<ProviderId> {
    Vec::new()
}

/// The registry's own trusts, each under the name the listing gives
/// it: what the order itself rests on.
#[must_use]
pub const fn own_trusts() -> [(&'static str, &'static Trust); 1] {
    [("", &UNDECLARED.trusts.length)]
}

/// Every trust this build declares, one line each: each source's
/// checks in the order the sources are asked in, then the registry's
/// own.
#[must_use]
pub fn trust_lines() -> Vec<Line<'static>> {
    Vec::new()
}

/// The listing of every trust this build declares, as `trusts.tsv`
/// is committed.
#[must_use]
pub fn listing() -> String {
    String::new()
}

#[cfg(test)]
#[path = "registry_test.rs"]
mod tests;

#[cfg(test)]
#[path = "registry_prop_test.rs"]
mod prop_tests;
