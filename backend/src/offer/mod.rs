//! What the app can play of a show, and through which of its two
//! ways of finding video a request is answered.
//!
//! The app has two ways. The released one searches one provider's
//! list of shows and plays what that list points at. The new one asks
//! the video sources ([`crate::sources`]) in their fixed order, each
//! answering for itself. A rollout switch chooses between them, and
//! [`mode`] is the one place that reads it.
//!
//! [`mode`] is the switch read into the mode a request runs in.
//! [`catalogue`] is the way to what the catalogue reads of a show for
//! the video sources ([`crate::foundation`]), which answers nothing
//! on the released path.
//!
//! The new mode's answer to "what of this show can be played, and how
//! far" is put together here: [`standing`] says which sources are
//! asked and whether each can be, [`answer`] decides who is asked
//! what, [`merge`] unites what they said into one answer, and
//! [`resume`] holds the rules for what follows from where the viewer
//! stands, which [`steps`] answers the pages with in both ways.
//! The availability check and its batch branch on the mode to reach
//! it. No play, download, hand-off or playable check branches yet:
//! each runs the released way whatever the switch says, and gains
//! its branch with the work that gives the new mode something to do
//! there.

pub mod answer;
pub mod catalogue;
pub mod merge;
pub mod mode;
pub mod resume;
pub mod standing;
pub mod steps;

pub use mode::{Mode, SourcesOn};

#[cfg(test)]
#[path = "testing_test.rs"]
pub(crate) mod testing;
