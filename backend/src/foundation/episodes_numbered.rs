//! Whether Kitsu's pages of a show are of a list it numbers on from an
//! earlier season ([`numbered_on`]), and what they say of the show's
//! episodes by their numbers when they are not ([`listed_by_number`]).
//! Split from [`super`] so each file stays inside the complexity
//! ratchet's per-file bar.

use std::collections::BTreeMap;

use super::{listed, Listed, Page};
use crate::meta::kitsu::KitsuEpisode;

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
