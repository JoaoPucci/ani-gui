//! Which copies a play takes ([`Copies`], [`taken`]), and the copy the
//! rest of a range is asked in ([`range_after_first`]). Split from
//! [`super`] for the per-file complexity bar.

use super::Which;
use crate::sources::CopyServed;

/// The copies a play takes ([`taken`]): whether a copy named and not
/// served falls back to the numbered one, and whether the numbered copy
/// may be served in another.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Copies {
    /// A play's: a copy named falls back, and the numbered copy is
    /// asked of every source after the named one. A play naming no copy
    /// takes the copy that has the episode.
    FallBack,
    /// A range that started on the named copy keeps it: no other copy
    /// serves.
    KeepNamed,
    /// A range in the numbered copy, or any episode of a range before one
    /// is served: a copy named falls back, and the numbered copy is
    /// served in no other.
    KeepNumbered,
}

/// The copy a play holding to `copies` takes an answer served in
/// `copy` as, from a step asking for `which` copy, `named` when it asks
/// for a copy the ask names: `None` when the play does not take it.
///
/// An answer in the copy its step asked for is taken as asked, and the
/// copy the play names is taken as named whichever step it served. The
/// numbered copy served for a named one is the default copy the play
/// falls to, taken at once, unless the play keeps to the named copy.
/// Another copy is no answer to a named ask, nor to a range: a play
/// naming no copy alone takes it.
#[must_use]
pub fn taken(which: Which, named: bool, copies: Copies, copy: CopyServed) -> Option<Which> {
    match copy {
        CopyServed::Numbered if named => (copies != Copies::KeepNamed).then_some(Which::Default),
        CopyServed::Named => Some(Which::AsAsked),
        CopyServed::Numbered => Some(which),
        CopyServed::Other => (!named && copies == Copies::FallBack).then_some(which),
    }
}

/// How the rest of a range asks, from the copy its first served episode
/// came from: the copy named, kept for every episode, or the numbered
/// copy, asked for with no copy named and served in no other. One
/// download is one copy throughout.
#[must_use]
pub fn range_after_first(named: Option<&str>, first: Which) -> (Option<String>, Copies) {
    match (named, first) {
        (Some(named), Which::AsAsked) => (Some(named.to_string()), Copies::KeepNamed),
        _ => (None, Copies::KeepNumbered),
    }
}
