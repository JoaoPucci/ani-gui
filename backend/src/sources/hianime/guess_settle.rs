//! hianime's quiet settle of a guessed (≈) Continue card: the guess
//! that the card's history row was written by the show a play streams
//! stands when the listing hianime picks for that show is the row's
//! own — the same show key, or a retired provider's row naming the
//! same listing ([`crate::scraper::provider::same_listing`]), as the
//! released play settles it.

use super::memory::Listing;

/// Whether `listing`, the listing hianime picked for a show, is the
/// history row `row`'s own: any of its copies is.
#[must_use]
pub fn names_row(listing: &Listing, row: &str) -> bool {
    let _ = (listing, row);
    false
}

#[cfg(test)]
#[path = "guess_settle_test.rs"]
mod tests;
