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
//! What a play found missing reaches the check and the cards through
//! [`noted`]: an episode a source noted, within the hour, as having
//! nothing for is not among what it holds.
//! A source's file can hold two of Kitsu's episodes: [`joined`]
//! decides from the evidence when it does, [`run`] gathers that
//! evidence at a play, and [`steps_joined`] answers the steps route
//! across the files kept as joined, in the new mode only.
//! The availability check, its batch and the warm of a list's cards
//! branch on the mode to reach it.
//!
//! A play is resolved here too: [`plan`] decides which sources one
//! episode asks and in what order, [`run`] asks them within their
//! budgets and holds the file served to [`length_check`] and the
//! viewer's subtitles, and [`play`] puts the two together for every
//! way of starting a video. The play routes branch on the mode to
//! reach it. So does the episode switch
//! ([`crate::commands::switch_episode`]): in the new mode it opens a
//! place inside a joined file as Continue does, reading the joins as
//! [`steps_joined`] does.

pub mod answer;
pub mod card;
pub mod catalogue;
pub(crate) mod embeds;
pub(crate) mod embeds_rule;
pub mod joined;
pub mod length_check;
pub mod merge;
pub mod mode;
pub(crate) mod noted;
pub mod plan;
pub mod play;
pub mod resume;
pub mod run;
pub mod standing;
pub mod steps;
pub mod steps_joined;

pub use mode::{Mode, SourcesOn};

#[cfg(test)]
#[path = "testing_test.rs"]
pub(crate) mod testing;

#[cfg(test)]
#[path = "embeds_fixture_test.rs"]
pub(crate) mod embeds_fixture;
