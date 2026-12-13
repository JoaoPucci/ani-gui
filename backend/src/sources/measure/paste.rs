//! The lines a run writes into the three places a trust is recorded,
//! exactly as each place writes them ("Changing a trust" in
//! `docs/sources.md`): the listing `backend/src/sources/trusts.tsv`, the
//! table in `docs/sources.md`, and the declaration in the source's
//! `trusts.rs`, or the registry's. Pure.

use super::tally::{Outcome, Tally};
use super::STUDY;
use crate::sources::registry::NAME as REGISTRY;
use crate::sources::trusts::{Line, CHECKED, TRUSTED};

/// Which trusts a run speaks for: the subject's dub trust, and the
/// order's trust that rests on it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Subject<'a> {
    /// The subject's label.
    pub source: &'a str,
    /// The check the registry's trust in the order is listed under.
    pub order: &'a str,
}

/// The check a source's dub trust is listed under.
pub const DUB: &str = "dub_same_as_sub";

/// One line of the listing, owning its words.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Entry {
    /// The source, or the registry.
    pub source: String,
    /// The check.
    pub check: String,
    /// `checked` or `trusted`.
    pub standing: &'static str,
    /// The measurement.
    pub study: String,
    /// What it found.
    pub sample: String,
    /// The day it was taken.
    pub measured_on: String,
}

impl Entry {
    /// The entry as a line of the listing.
    #[must_use]
    pub fn line(&self) -> Line<'_> {
        todo!()
    }
}

/// What the subject's dub trust is recorded as having found.
#[must_use]
pub fn dub_sample(tally: &Tally) -> String {
    todo!()
}

/// What the order's trust is recorded as having found.
#[must_use]
pub fn order_sample(tally: &Tally) -> String {
    todo!()
}

/// The lines a run with `tally` and `outcome` writes, measured on
/// `day`: both trusts renewed, both made `checked`, or nothing.
#[must_use]
pub fn changes(outcome: Outcome, tally: &Tally, subject: Subject<'_>, day: &str) -> Vec<Entry> {
    todo!()
}

/// `current` with each of `changes` written over the line of its
/// source and check, in place.
#[must_use]
pub fn listing<'a>(current: &[Line<'a>], changes: &'a [Entry]) -> Vec<Line<'a>> {
    todo!()
}

/// The table in `docs/sources.md` for `lines`, its header and rule
/// included, as `tests/arch/source_trusts.sh` builds it.
#[must_use]
pub fn table(lines: &[Line<'_>]) -> String {
    todo!()
}

/// Where `line` is declared, from the repository's root.
#[must_use]
pub fn declared_in(line: &Line<'_>) -> String {
    todo!()
}

/// `line` as its declaration writes it: a field of the source's
/// `TRUSTS`, or the registry's own static named after the check.
#[must_use]
pub fn declaration(line: &Line<'_>) -> String {
    todo!()
}

/// The `Trust` of `line`, its lines after the first indented by
/// `indent`, each word written as a Rust string literal.
fn trust(line: &Line<'_>, indent: &str) -> String {
    todo!()
}

#[cfg(test)]
#[path = "paste_test.rs"]
mod tests;
