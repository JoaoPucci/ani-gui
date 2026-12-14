//! "Check now": one request to a source's site, because a viewer
//! asked, and its health recorded from the answer. It is a trial
//! (`docs/sources.md`, "When a source does not answer"), run whether
//! or not one is due and whether or not the source is switched on:
//! the viewer pressed the button for that source.
//!
//! What is asked is the cheapest question each kind of source
//! answers, about a show every catalogue carries, and the answer
//! itself is not kept: a source asked by number is asked whether it
//! has the first episode of MyAnimeList's entry [`ENTRY`], and a
//! source with a list of its own is asked for [`TITLE`] in it. Only
//! whether the site answered counts.

/// The MyAnimeList entry a source asked by number is asked about.
pub const ENTRY: u32 = 1;

/// The title a source with a list of its own is searched for.
pub const TITLE: &str = "Cowboy Bebop";

/// How long the site has to answer before the check counts it as not
/// answering.
pub const BUDGET: std::time::Duration = std::time::Duration::from_secs(6);

use crate::error::AniError;
use crate::sources::health::Outcome;

/// What the check's `answer` says of the site, for its health: `None`
/// when it says nothing of it.
#[must_use]
pub fn outcome_of(answer: &Result<(), AniError>) -> Option<Outcome> {
    let _ = answer;
    None
}

#[cfg(test)]
#[path = "check_test.rs"]
mod tests;
