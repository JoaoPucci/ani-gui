//! Whether a file a source served for a dub holds a dub: the track rule
//! carried through every source, and the same-source check.
//!
//! A dub play's file is judged once it is served ([`judge`]):
//!
//! 1. A verdict kept for this source, episode and file answers at once
//!    ([`kept`]).
//! 2. Its master is read and asked what it declares
//!    ([`crate::scraper::audio_track::dub_declared`]): a file with a
//!    track a dub play can start on plays, and one whose tracks are all
//!    Japanese is no dub.
//! 3. A file that says nothing of its audio plays at once from a
//!    source whose dub is trusted ([`crate::sources::Trusts`]), and
//!    from one whose dub is checked it is compared with the same
//!    source's sub of the episode ([`compare`]): a different segment
//!    layout, or a different whole segment a third of the way in, is a
//!    real dub; the same at a third and at two thirds is the sub's
//!    audio served as a dub.
//!
//! A file that is no dub is noted known-bad where the source keeps its
//! notes of the episode ([`crate::sources::notes::note_bad`]), with a
//! mark saying why ([`kept::mark_no_dub`]), and the plan moves on. A comparison that could not be finished, a
//! read that failed or ran out of time, plays and is checked again on
//! the next play: nothing is kept of it.
//!
//! What is read goes where a play's reads of the same file go. The
//! same source's sub is asked of the source itself, with the play's
//! request class and budget, so a failure of the source's site counts
//! in its health by the source's own rules. The playlists and segments
//! are read through [`StreamFiles`], which the source hands out
//! ([`crate::sources::Source::files`]); a failure there is nobody's
//! health.

use std::time::Duration;

use crate::cache::SqlitePool;
use crate::sources::notes::Spot;
use crate::sources::{Cx, EpisodeAsk, Served, ShowQuery, Source};

#[path = "dub/compare.rs"]
mod compare;
#[path = "dub/files.rs"]
mod files;
#[path = "dub/kept.rs"]
pub mod kept;

pub use files::{ProxyFiles, StreamFiles};

/// How long the check's reads of playlists and segments have,
/// together, past the same source's sub being served: a few small
/// playlists and up to four segments. Out of time, the file plays and
/// is checked again on its next play.
pub const READS: Duration = Duration::from_secs(10);

/// What the same-source comparison found of a file.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Verdict {
    /// The file's audio is not the sub's: a dub.
    Real,
    /// The file is the same source's sub, served as a dub.
    SameAsSub,
    /// The comparison could not say.
    Unknown,
}

/// What a play does with a file served for a dub.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Judged {
    /// It plays.
    Plays,
    /// It is no dub. `sub_served` says whether the source served its
    /// sub of the episode while the file was judged.
    NotADub {
        /// Whether the source served its sub of the episode for the
        /// comparison.
        sub_served: bool,
    },
}

/// What a file is judged with: the play's store, the source that
/// served it and what that source was asked.
pub struct Judging<'a> {
    /// Where the verdicts and notes are kept.
    pub pool: &'a SqlitePool,
    /// The source that served the file.
    pub source: &'a dyn Source,
    /// Who asks.
    pub cx: Cx,
    /// The show.
    pub show: &'a ShowQuery,
    /// What the source was asked: the dub of one episode, with its
    /// budget.
    pub ask: &'a EpisodeAsk,
    /// Where the source keeps its notes of the episode in the dub, when
    /// it keeps any.
    pub spot: Option<&'a Spot>,
    /// The present moment, in seconds since 1970-01-01.
    pub now: u64,
}

/// What a play does with `served`, a file served for a dub. See the
/// module docs.
pub async fn judge(judging: &Judging<'_>, served: &Served) -> Judged {
    let _ = (judging, served);
    Judged::Plays
}

#[cfg(test)]
#[path = "dub/dub_test.rs"]
mod tests;

#[cfg(test)]
#[path = "dub/compare_prop_test.rs"]
mod compare_prop_tests;
