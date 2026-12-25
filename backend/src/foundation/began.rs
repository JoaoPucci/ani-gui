//! The year a show began, read off the start date Kitsu gives it.

/// The year `start_date` opens with: its first four characters,
/// when all four are digits and name a year past zero. Kitsu writes
/// a date as `1998-04-03`; the pages read the year off it the same
/// way before they ask for a play.
#[must_use]
pub(super) fn year(start_date: &str) -> Option<u32> {
    let leading = start_date.get(..4)?;
    if !leading.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    leading.parse().ok().filter(|year| *year > 0)
}

#[cfg(test)]
#[path = "began_test.rs"]
mod tests;

#[cfg(test)]
#[path = "began_prop_test.rs"]
mod prop_tests;
