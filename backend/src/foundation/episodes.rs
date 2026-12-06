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
use std::num::NonZeroU32;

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

/// What Kitsu's record `episode` says of an episode, when it numbers
/// one. An episode numbered zero is none of the show's numbered
/// episodes, and is left out as one with no number is.
fn facts_of(episode: &KitsuEpisode) -> Option<EpisodeFacts> {
    Some(EpisodeFacts {
        number: episode.number.filter(|n| *n >= 1)?,
        length_minutes: episode.length.and_then(NonZeroU32::new),
        aired_on: crate::account::episode_map_rules::days(episode.airdate.as_deref()),
    })
}

/// The highest episode number among `records`.
fn last_numbered(records: &[KitsuEpisode]) -> Option<u32> {
    records.iter().filter_map(facts_of).map(|f| f.number).max()
}

/// Where Kitsu's list ends, when a page among `pages` ends it: the
/// last episode of a page that is not full, or of a full page whose
/// next page is at hand and empty. With several such pages, kept at
/// different times, the furthest one decides.
fn end_of(pages: &BTreeMap<u32, Vec<KitsuEpisode>>, page_size: usize) -> Option<u32> {
    pages.iter().rev().find_map(|(place, records)| {
        if records.is_empty() {
            let before = pages.get(&place.checked_sub(1)?)?;
            return (before.len() == page_size)
                .then(|| last_numbered(before))
                .flatten();
        }
        (records.len() < page_size)
            .then(|| last_numbered(records))
            .flatten()
    })
}

/// What `pages` say of a show's episodes. Each is one of Kitsu's
/// pages for the show, keyed by its place among them, from 1, and
/// holding at most `page_size` episodes.
#[must_use]
pub fn listed(pages: &BTreeMap<u32, Vec<KitsuEpisode>>, page_size: usize) -> Listed {
    let mut by_number: BTreeMap<u32, EpisodeFacts> = BTreeMap::new();
    for facts in pages.values().flatten().filter_map(facts_of) {
        // An episode on two pages keeps the earlier page's record.
        by_number.entry(facts.number).or_insert(facts);
    }
    Listed {
        episodes: by_number.into_values().collect(),
        end: end_of(pages, page_size),
    }
}

/// The page that holds the show's episode `episode` when Kitsu lists
/// its episodes from 1 with none missing, `page_size` to a page.
/// `None` for episode zero, which is no episode, and for a page size
/// of zero.
#[must_use]
pub fn page_holding(episode: u32, page_size: u32) -> Option<u32> {
    let before = episode.checked_sub(1)?;
    Some(before.checked_div(page_size)? + 1)
}

#[cfg(test)]
#[path = "episodes_test.rs"]
pub(super) mod tests;

#[cfg(test)]
#[path = "episodes_prop_test.rs"]
mod prop_tests;
