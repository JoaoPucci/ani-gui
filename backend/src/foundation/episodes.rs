//! Kitsu's facts of a show's episodes, from the pages of them the
//! app holds.
//!
//! The app reads a show's episodes from Kitsu a page of twenty at a
//! time and keeps each page. What is read here is those kept pages
//! and nothing else: each episode's length and air day, and where
//! Kitsu's list ends, when the page that ends it is among them.
//!
//! A length Kitsu does not give is absent, and so is a length of
//! zero, which Kitsu writes for an episode it knows nothing of. A
//! file can only be checked against a length somebody measured.

use std::collections::BTreeMap;

use crate::meta::kitsu::KitsuEpisode;
use crate::sources::EpisodeFacts;

/// What the pages at hand say of a show's episodes.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Listed {
    /// The facts of every numbered episode on the pages, in the
    /// order of their numbers, each once.
    pub episodes: Vec<EpisodeFacts>,
    /// The number of the last episode Kitsu lists, when the page
    /// that ends its list is among those at hand.
    pub end: Option<u32>,
}

/// What `pages` say of a show's episodes. Each is one of Kitsu's
/// pages for the show, keyed by its place among them, from 1, and
/// holding at most `page_size` episodes.
#[must_use]
pub fn listed(pages: &BTreeMap<u32, Vec<KitsuEpisode>>, page_size: usize) -> Listed {
    let _ = (pages, page_size);
    Listed::default()
}

/// The page that holds the show's episode `episode` when Kitsu lists
/// its episodes from 1 with none missing, `page_size` to a page.
/// `None` for episode zero, which is no episode, and for a page size
/// of zero.
#[must_use]
pub fn page_holding(episode: u32, page_size: u32) -> Option<u32> {
    let _ = (episode, page_size);
    None
}

#[cfg(test)]
#[path = "episodes_test.rs"]
mod tests;

#[cfg(test)]
#[path = "episodes_prop_test.rs"]
mod prop_tests;
