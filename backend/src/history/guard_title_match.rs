//! The title-match decisions the guard keeps: which window took the
//! last decision under each key, and where among its decisions, so a
//! write decided earlier and landing later stores nothing over it
//! ([`crate::commands::title_match_store`]). Held with the history,
//! since a title match is stored only while a history row carries the
//! title.

use super::Held;

impl Held<'_> {
    /// The last decision taken under the title-match key `key`, as far
    /// as this process saw: the window that decided it, and its place.
    #[must_use]
    pub fn title_match_decision(&self, key: &str) -> Option<(&str, u64)> {
        self.removals
            .title_matches
            .get(key)
            .map(|(by, n)| (by.as_str(), *n))
    }

    /// Record that the window `by` decided a title match at place `n`
    /// under `key`, as its write is sent: one that fails is tried again,
    /// and holds the window's older decisions back meanwhile.
    pub fn title_match_decided(&mut self, key: &str, by: &str, n: u64) {
        self.removals
            .title_matches
            .insert(key.to_owned(), (by.to_owned(), n));
    }
}
