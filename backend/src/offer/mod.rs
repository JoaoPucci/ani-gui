//! What the app can play of a show, and through which of its two
//! ways of finding video a request is answered.
//!
//! The app has two ways. The released one searches one provider's
//! list of shows and plays what that list points at. The new one asks
//! the video sources ([`crate::sources`]) in their fixed order, each
//! answering for itself. A rollout switch chooses between them, and
//! [`mode`] is the one place that reads it.
//!
//! Only the mode is written so far. Nothing branches on it yet: every
//! play, download, hand-off and playable check runs the released way
//! whatever the switch says. Each entry point gains its branch with
//! the work that gives the new mode something to do there.

pub mod catalogue;
pub mod mode;

pub use mode::{Mode, SourcesOn};

#[cfg(test)]
#[path = "testing_test.rs"]
pub(crate) mod testing;
