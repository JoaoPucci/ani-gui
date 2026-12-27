//! Kitsu's facts of a show's episodes, from the pages of them the
//! app holds.
//!
//! The app reads a show's episodes from Kitsu a page of twenty at a
//! time and keeps each page. What is read here is those kept pages
//! and nothing else: each episode's length and air day, and where
//! Kitsu's list ends, when the pages show it.
//!
//! A length Kitsu does not give is absent, and so is a length of
//! zero, which Kitsu writes for an episode it knows nothing of. A
//! file can only be checked against a length somebody measured.
//!
//! A kept page is not Kitsu's page. The app drops a row Kitsu gives
//! neither a title nor an air date before it keeps a page, so a page
//! of nineteen kept rows may be one Kitsu served twenty on, and the
//! count of kept rows says nothing of whether the list goes on.
//! Where the list ends is read off the count of rows Kitsu served,
//! which is known only for a page the catalogue's own read fetched
//! (the `page_fact` module beside this one). The rule, in full:
//!
//! - The list is seen to end on the furthest page at hand that is
//!   not known to have been served empty, and only when Kitsu served
//!   that page short. A page with no count ends nothing. A page
//!   served empty is passed over: it says the list ended before it
//!   when it was read, and not that a full page before it, read at
//!   some other time, is still the last.
//! - It ends at the highest episode at hand, and only when that last
//!   page holds it and was served whole: every row served on it is
//!   kept. A dropped row may be an episode past the highest one
//!   kept, since a kept page does not say where it stood.
//!
//! An end rests on the last page alone because one page is one
//! moment of Kitsu's list. Each page is read when somebody needs it
//! and kept for a day or more, so two pages at hand may be the list
//! at two times, with episodes added or rows moved in between. The
//! last page, served short, was where the list ended when it was
//! read, and Kitsu serves rows in the order of their numbers, so
//! the highest episode on it was the list's last. The other pages
//! are asked one thing: whether they hold a higher episode. If one
//! does, the pages were not read from the same list and no end is
//! said. Rows dropped on them, counts missing for them and pages
//! not at hand take nothing away.
//!
//! An end said is the end as of that read. The list may have grown
//! since, for as long as the page is kept. Only the end rests on
//! that one read: the facts of an episode held on two pages are
//! those of the page nearer the front of the list, so the air day
//! of the last episode may come from a page read at another time.
//!
//! Anything else is no end. That is the common answer for a show on
//! air, whose upcoming episodes Kitsu lists with no title and no
//! date.

use std::collections::BTreeMap;
use std::num::NonZeroU32;

use crate::meta::kitsu::KitsuEpisode;
use crate::sources::EpisodeFacts;

/// One of Kitsu's pages of a show's episodes, as the app holds it.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Page {
    /// The rows of the page the app kept.
    pub kept: Vec<KitsuEpisode>,
    /// How many rows Kitsu served on the page, when that was recorded
    /// for the page as it is kept.
    pub served: Option<usize>,
}

impl Page {
    /// How many rows Kitsu served, when the count can be this page's:
    /// no fewer than are kept.
    fn served(&self) -> Option<usize> {
        self.served.filter(|served| *served >= self.kept.len())
    }

    /// Whether every row Kitsu served on the page is kept.
    fn whole(&self) -> bool {
        self.served() == Some(self.kept.len())
    }
}

/// What the pages at hand say of a show's episodes.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Listed {
    /// The facts of every numbered episode on the pages, in the
    /// order of their numbers, each once.
    pub episodes: Vec<EpisodeFacts>,
    /// The number of the last episode Kitsu listed when the last of
    /// its pages was read, when the pages at hand show it (see the
    /// module docs). No episode at hand is past it.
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

/// The last page of Kitsu's list, when `pages` show which it is: the
/// furthest not known to have been served empty, where Kitsu served
/// it short.
fn last_page(pages: &BTreeMap<u32, Page>, page_size: usize) -> Option<&Page> {
    let page = pages.values().rev().find(|page| page.served() != Some(0))?;
    let short = page.served()? < page_size;
    short.then_some(page)
}

/// Whether `pages` show that Kitsu's list ends at `highest`, the
/// highest episode at hand: its last page was served whole and holds
/// that episode (see the module docs).
fn ends_at(pages: &BTreeMap<u32, Page>, page_size: usize, highest: u32) -> bool {
    let holds = |page: &Page| page.kept.iter().any(|row| row.number == Some(highest));
    last_page(pages, page_size).is_some_and(|page| page.whole() && holds(page))
}

/// What `pages` say of a show's episodes. Each is one of Kitsu's
/// pages for the show, keyed by its place among them, from 1, and
/// served with at most `page_size` rows.
#[must_use]
pub fn listed(pages: &BTreeMap<u32, Page>, page_size: usize) -> Listed {
    let mut by_number: BTreeMap<u32, EpisodeFacts> = BTreeMap::new();
    let rows = pages.values().flat_map(|page| &page.kept);
    for facts in rows.filter_map(facts_of) {
        // An episode on two pages keeps the record of the page nearer
        // the front of the list, whichever of the two was read later.
        by_number.entry(facts.number).or_insert(facts);
    }
    // Pages kept at different times need not line up, so the highest
    // episode at hand is not always on the page the list is seen to
    // end on. Where it is not, no end is said.
    let end = by_number
        .keys()
        .next_back()
        .copied()
        .filter(|highest| ends_at(pages, page_size, *highest));
    Listed {
        episodes: by_number.into_values().collect(),
        end,
    }
}

/// Whether `pages`, Kitsu's pages of a show counting `count` with at
/// most `page_size` rows each, are of a list it numbers on from an
/// earlier season: one that starts on the count's last episode or past
/// it, and not on 1. Its rows are the episodes the count gives from 1,
/// so none is the episode of its number. With no count there is no
/// such list.
///
/// Where the list starts is read off the first page at hand with a
/// numbered row: its lowest number (Kitsu's number, else its number
/// within the season, as the show's page reads a row), less a full page
/// for each page before it. On Kitsu's first page that is exact. On a
/// later one, rows left out before it (Kitsu's, or ones dropped for
/// want of a title and a date) only make the list seem to start later.
/// A list from 1 with none left out at the head of that page seems to
/// start at 1, whatever its count.
#[must_use]
pub fn numbered_on(pages: &BTreeMap<u32, Page>, page_size: usize, count: Option<u32>) -> bool {
    pages
        .iter()
        .find_map(|(place, page)| Some((*place, lowest(&page.kept)?)))
        .is_some_and(|(place, lowest)| starts_on_count(place, lowest, page_size, count))
}

/// [`numbered_on`] for `rows`, Kitsu's page `place` read alone.
#[must_use]
pub fn page_numbered_on(
    place: u32,
    rows: &[KitsuEpisode],
    page_size: usize,
    count: Option<u32>,
) -> bool {
    lowest(rows).is_some_and(|lowest| starts_on_count(place, lowest, page_size, count))
}

/// The lowest episode number among `rows`: each row's number, else its
/// number within the season.
fn lowest(rows: &[KitsuEpisode]) -> Option<u32> {
    rows.iter()
        .filter_map(|row| row.number.or(row.relative_number))
        .filter(|n| *n >= 1)
        .min()
}

/// Whether a list whose page `place` starts with episode `lowest`
/// starts, by it, on `count` or past it, and not on 1.
fn starts_on_count(place: u32, lowest: u32, page_size: usize, count: Option<u32>) -> bool {
    let Some(count) = count.filter(|n| *n >= 1) else {
        return false;
    };
    let size = u64::try_from(page_size).unwrap_or(u64::MAX);
    let before = u64::from(place.saturating_sub(1)).saturating_mul(size);
    let starts = u64::from(lowest).saturating_sub(before);
    starts > 1 && starts >= u64::from(count)
}

/// What `pages` say of a show counting `count`, its episodes looked up
/// by their numbers ([`listed`]): nothing for a list numbered on
/// ([`numbered_on`]), whose rows are not the episodes of their numbers.
#[must_use]
pub fn listed_by_number(
    pages: &BTreeMap<u32, Page>,
    page_size: usize,
    count: Option<u32>,
) -> Listed {
    if numbered_on(pages, page_size, count) {
        return Listed::default();
    }
    listed(pages, page_size)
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
