//! The title-match decisions the guard keeps: which window decided the
//! match last stored under each key, and where among its decisions, so
//! a write decided earlier and landing later stores nothing over it
//! ([`crate::commands::title_match_store`]). Held with the history,
//! since a title match is stored only while a history row carries the
//! title.

use super::Held;

impl Held<'_> {
    /// The decision last stored under the title-match key `key`, as far
    /// as this process saw: the window that decided it, and its place.
    #[must_use]
    pub fn title_match_decision(&self, key: &str) -> Option<(&str, u64)> {
        self.removals
            .title_matches
            .get(key)
            .map(|(by, n)| (by.as_str(), *n))
    }

    /// Record that a title match the window `by` decided at place `n`
    /// was stored under `key`.
    pub fn title_match_stored(&mut self, key: &str, by: &str, n: u64) {
        self.removals
            .title_matches
            .insert(key.to_owned(), (by.to_owned(), n));
    }
}
