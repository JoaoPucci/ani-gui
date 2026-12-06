//! hianime as a video source.
//!
//! hianime has a list of shows of its own: a show is searched for
//! there by its titles and picked, and the episodes are the rows of
//! the listing found. That list is what the other sources lack, so
//! hianime brings what only a list carries: the label of a recap or
//! an extra episode, second copies of a show, shows with no
//! MyAnimeList number, and the reading that settles a show guessed
//! from a history row without asking the viewer.
//!
//! The client that reads its pages is
//! [`crate::scraper::hianime::HianimeClient`], asked today through the
//! resolver's provider seam. Nothing here asks it yet.

#[cfg(test)]
#[path = "descriptor_test.rs"]
mod tests;
