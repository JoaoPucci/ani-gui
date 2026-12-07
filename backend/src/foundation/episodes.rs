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
    /// The number of the last episode Kitsu lists, when the pages at
    /// hand show where its list ends. No episode at hand is past it.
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

/// Whether `pages` show where Kitsu's list ends. Only the furthest
/// page holding records says, and only when it holds a numbered
/// episode: it is not full, or it is full and the page after it is at
/// hand and empty. A page before it that looks like an end was kept
/// when the list was shorter. A furthest page with no numbered
/// episode says where no episode is, and the pages between it and
/// the episodes at hand may not be at hand.
fn ends(pages: &BTreeMap<u32, Vec<KitsuEpisode>>, page_size: usize) -> bool {
    let furthest = pages.iter().rev().find(|(_, records)| !records.is_empty());
    furthest.is_some_and(|(place, records)| {
        let last = records.len() < page_size
            || place
                .checked_add(1)
                .and_then(|after| pages.get(&after))
                .is_some_and(Vec::is_empty);
        last && records.iter().any(|record| facts_of(record).is_some())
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
    // Where the list is seen to end, its last episode is the highest
    // one at hand. Pages kept at different times need not line up, so
    // that is not always the furthest page's highest.
    let end = ends(pages, page_size)
        .then(|| by_number.keys().next_back().copied())
        .flatten();
    Listed {
        episodes: by_number.into_values().collect(),
        end,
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
