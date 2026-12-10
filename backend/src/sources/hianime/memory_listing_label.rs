//! The label the app numbers a listing's row by, every row of a listing
//! so labelled, and whether a row is an extra. Pure.

use crate::commands::play_native_numbering::{numbering_offset, per_entry_fraction};
use crate::scraper::provider::EpisodeRef;

/// The label `row` is numbered by in the app, in a listing whose
/// numbering is shifted by `offset`: a fractional tag shifted into the
/// entry's numbering, a whole number less the shift.
#[must_use]
pub fn label_of(row: &EpisodeRef, offset: u32) -> String {
    match row.number2.as_deref() {
        Some(tag) => match whole(tag) {
            Some(n) => n.saturating_sub(offset).to_string(),
            None => per_entry_fraction(tag, offset),
        },
        None => row.number.saturating_sub(offset).to_string(),
    }
}

/// The whole number a tag names, `None` for a fractional one.
fn whole(tag: &str) -> Option<u32> {
    if let Ok(n) = tag.parse::<u32>() {
        return Some(n);
    }
    let value = tag.parse::<f64>().ok()?;
    (value.is_finite() && value.fract() == 0.0 && (0.0..=f64::from(u32::MAX)).contains(&value))
        .then_some(value as u32)
}

/// Whether `row` is an extra: a row whose tag names no whole number.
pub(super) fn is_extra(row: &EpisodeRef) -> bool {
    row.number2
        .as_deref()
        .is_some_and(|tag| whole(tag).is_none())
}

/// Every row of `episodes`, as its row and the label the app numbers
/// it by.
pub(super) fn listed_of(episodes: &[EpisodeRef]) -> Vec<(u32, String)> {
    let offset = numbering_offset(episodes);
    episodes
        .iter()
        .map(|row| (row.number, label_of(row, offset)))
        .collect()
}
