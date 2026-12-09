//! The executor of a play's plan ([`super::plan`]): asks each source in
//! turn, notes what it learns, checks the file it is served, and says
//! what the play gets.
//!
//! Each source is asked within its budget ([`super::plan::budget`]),
//! with a second of grace before the executor cuts it. A source that
//! says it does not have the episode is noted as not having it, and the
//! plan moves on. A source that did not answer is recorded in its own
//! health by the source itself; one the executor had to cut is recorded
//! here, as a site that did not answer. A refusal by the app's own gate
//! is never recorded.
//!
//! The file served first is checked against Kitsu's length for the
//! episode ([`super::length_check`]), and then against the subtitles
//! the viewer wants. See [`run`].
//!
//! After [`WATCHDOG`] with nothing served, the page is told the play is
//! still working, and told again at each source asked after that. The
//! play is never cancelled for it.

use std::sync::Arc;
use std::time::Duration;

use super::plan::{Copies, Which};
use crate::cache::SqlitePool;
use crate::sources::{Cx, EpisodeAsk, Served, ShowQuery, Source, SourceId};

/// How long a play runs with nothing served before the page is told it
/// is still working.
pub const WATCHDOG: Duration = Duration::from_secs(5);

/// How long past its budget a source is left before the executor cuts
/// it.
pub const GRACE: Duration = Duration::from_secs(1);

/// One source as a play sees it.
#[derive(Clone)]
pub struct Seat {
    /// The source.
    pub source: Arc<dyn Source>,
    /// Whether it can be asked now.
    pub usable: bool,
    /// Whether it is down and due a trial.
    pub trial_due: bool,
}

/// What one play asks.
#[derive(Debug, Clone, Copy)]
pub struct Asked<'a> {
    /// The show.
    pub show: &'a ShowQuery,
    /// The episode, the audio and the copy, with the viewer's captions.
    pub ask: &'a EpisodeAsk,
    /// Who asks.
    pub cx: Cx,
    /// Whether a named copy falls back to the numbered one.
    pub copies: Copies,
}

/// What a play is served.
#[derive(Debug, Clone, PartialEq)]
pub struct Played {
    /// The source that served it.
    pub source: SourceId,
    /// The copy it is.
    pub which: Which,
    /// The stream and what was read of the file.
    pub served: Served,
}

/// Why nothing was served.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Unserved {
    /// A source that might have had it did not answer, answered
    /// nothing that settles it, or could not be asked: the episode
    /// cannot be played right now.
    NotNow,
    /// Every source that could be asked said it does not have it.
    Unavailable,
}

/// Run the plan for `asked` over `seats`, telling `on_still` which
/// source is being asked once the play has run [`WATCHDOG`] with
/// nothing served, and at each source asked after that.
///
/// # Errors
/// [`Unserved`] when no source served the episode.
pub async fn run(
    pool: &SqlitePool,
    seats: &[Seat],
    asked: &Asked<'_>,
    on_still: &mut (dyn FnMut(SourceId) + Send),
) -> Result<Played, Unserved> {
    let _ = (pool, seats, asked, on_still);
    Err(Unserved::Unavailable)
}

#[cfg(test)]
#[path = "run_fake_test.rs"]
pub(crate) mod fake;

#[cfg(test)]
#[path = "run_test.rs"]
mod tests;

#[cfg(test)]
#[path = "run_length_test.rs"]
mod length_tests;

#[cfg(test)]
#[path = "run_captions_test.rs"]
mod captions_tests;
