//! What a video source is trusted for, and on what evidence.
//!
//! Two checks can be run on a file a source serves: that a file
//! served as a dub is not a copy of the source's sub of that episode
//! with no dubbed audio in it ([`Trusts::dub_same_as_sub`]), and that
//! the file is about as long as the episode it was asked for
//! ([`Trusts::length`]). For each, a source is either checked or
//! trusted, and either way the choice carries the measurement it rests
//! on ([`Evidence`]). This module is the declaration. The dub check
//! reads [`Trusts::dub_same_as_sub`] ([`crate::sources::dub`]); the
//! length check runs on every source's files whatever it declares.
//!
//! Nobody is trusted by omission. [`Trusts`] has no `Default` and is
//! not `Clone`, so a declaration writes every field, and
//! `tests/arch/source_trusts.sh` refuses the struct-update shorthand
//! in the files where shipped code may write a trust by its plain
//! name. `tests/arch/provider_names.sh` refuses a source's directory
//! that reaches into another source's module, which is how a source
//! would take another's declaration whole. Each check's header says
//! what gets past it. What nothing gets past is the listing: every
//! trust in a source's descriptor is a line under the source's own
//! name, with the words it rests on, in a file a reviewer reads.
//!
//! The declarations are listed one per line ([`listing`]), and a test
//! holds the listing to the committed `trusts.tsv`, so a new source or
//! a changed trust is a diff in a file a reviewer reads.
//!
//! This file holds the types and nothing that needs two dots in a
//! row: the same check refuses them here as in a trust file.

/// The measurement a trust rests on.
#[derive(Debug, PartialEq, Eq)]
pub struct Evidence {
    /// The measurement's name, as `docs/sources.md` describes it.
    pub study: &'static str,
    /// What the measurement found, in its own numbers where it
    /// counted, and nothing else.
    pub sample: &'static str,
    /// The day it was measured, `YYYY-MM-DD`, in Japan Standard Time.
    pub measured_on: &'static str,
}

/// Whether a check runs on a source's files.
#[derive(Debug, PartialEq, Eq)]
pub enum Trust {
    /// The check runs on this source's files.
    Checked {
        /// What the measurement found. Where that is nothing against
        /// the source, the comment beside the declaration says why
        /// the check runs all the same.
        because: Evidence,
    },
    /// The check does not run on this source's files.
    Trusted {
        /// The measurement the source earned that on.
        because: Evidence,
    },
}

impl Trust {
    /// The evidence the choice rests on.
    #[must_use]
    pub const fn because(&self) -> &Evidence {
        match self {
            Self::Checked { because } | Self::Trusted { because } => because,
        }
    }

    /// Whether the check is left out for the source.
    #[must_use]
    pub const fn is_trusted(&self) -> bool {
        matches!(self, Self::Trusted { because: _ })
    }

    /// The choice as the listing writes it: `checked` or `trusted`.
    #[must_use]
    pub const fn standing(&self) -> &'static str {
        if self.is_trusted() {
            TRUSTED
        } else {
            CHECKED
        }
    }
}

/// How the listing writes a check that runs.
pub const CHECKED: &str = "checked";

/// How the listing writes a check that is left out.
pub const TRUSTED: &str = "trusted";

/// What one source is trusted for: one choice per check, each written
/// out where the source is declared.
#[derive(Debug, PartialEq, Eq)]
pub struct Trusts {
    /// Whether a file this source serves as a dub is compared with
    /// the source's own sub of that episode before it is taken for a
    /// dub.
    pub dub_same_as_sub: Trust,
    /// Whether a file's length is compared with the length Kitsu
    /// gives the episode.
    pub length: Trust,
}

impl Trusts {
    /// Every check under the name the listing gives it, in the order
    /// the listing writes them. The fields are taken apart by name,
    /// so a check added to the struct does not compile until it is
    /// listed here.
    #[must_use]
    pub const fn checks(&self) -> [(&'static str, &Trust); 2] {
        let Self {
            dub_same_as_sub,
            length,
        } = self;
        [("dub_same_as_sub", dub_same_as_sub), ("length", length)]
    }
}

pub mod expiry;
pub mod listing;

pub use listing::{is_date, render, Line};

#[cfg(test)]
#[path = "trusts_test.rs"]
mod tests;

#[cfg(test)]
#[path = "trusts_prop_test.rs"]
mod prop_tests;
