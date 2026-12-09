//! The history key a play in the video sources records: the Kitsu
//! entry's, whichever source served it (`kitsu:<id>`). A row under it
//! names no source, so it outlives every source the app may drop, and
//! its Kitsu id is its key rather than a match the row was given.
//!
//! Rows a released version wrote keep their keys — a provider's show
//! key, or a bare id from before keys were labelled — and are read as
//! before. A show both kinds of row record is one show: the history's
//! readers already settle two rows for one Kitsu entry by the later
//! watch.

/// What every neutral key starts with.
pub const PREFIX: &str = "kitsu:";

/// The neutral key for the Kitsu entry `kitsu_id`.
#[must_use]
pub fn key(kitsu_id: &str) -> String {
    format!("{PREFIX}{kitsu_id}")
}

/// The Kitsu id a neutral key names, or none for any other key.
#[must_use]
pub fn kitsu_of(id: &str) -> Option<&str> {
    // Exactly the digits: a padded id is no key this module made.
    id.strip_prefix(PREFIX)
        .filter(|rest| super::kitsu_id_in(rest) == Some(*rest))
}

#[cfg(test)]
#[path = "neutral_test.rs"]
mod tests;
