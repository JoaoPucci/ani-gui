//! What the app can play of a show, and through which of its two
//! ways of finding video a request is answered.
//!
//! The app has two ways. The released one searches one provider's
//! list of shows and plays what that list points at. The new one asks
//! the video sources ([`crate::sources`]) in their fixed order, each
//! answering for itself. A rollout switch chooses between them, and
//! [`mode`] is the one place that reads it.
//!
//! Two things are written so far: the mode, and [`catalogue`], the
//! way to what the catalogue reads of a show for the video sources
//! ([`crate::foundation`]), which answers nothing on the released
//! path. No play, download, hand-off or playable check branches on
//! the mode yet: each runs the released way whatever the switch
//! says, and gains its branch with the work that gives the new mode
//! something to do there.

pub mod answer;
pub mod catalogue;
pub mod merge;
pub mod mode;
pub mod resume;
pub mod standing;

pub use mode::{Mode, SourcesOn};

#[cfg(test)]
#[path = "testing_test.rs"]
pub(crate) mod testing;
