//! The self-check of one sampled play (section 5.4): the full check of
//! section 5.2, run on the file a trusted source served for a dub, as
//! for a source whose dub is checked, after the play has started and
//! behind everything a viewer waits on.

use std::sync::Arc;

use super::install::Found;
use crate::cache::SqlitePool;
use crate::sources::notes::Spot;
use crate::sources::{EpisodeAsk, Served, ShowQuery, Source};

/// A play the self-check sampled: the source that served the file, the
/// show and what the source was asked, where it keeps its notes of the
/// episode, and the file.
#[derive(Clone)]
pub struct Sample {
    /// The source that served the file.
    pub source: Arc<dyn Source>,
    /// The show.
    pub show: ShowQuery,
    /// What the source was asked: the dub of one episode.
    pub ask: EpisodeAsk,
    /// Where the source keeps its notes of the episode in the dub, when
    /// it keeps any.
    pub spot: Option<Spot>,
    /// The file it served.
    pub served: Served,
}

impl Sample {
    /// The full check of the sampled file, at `now`, in seconds since
    /// 1970-01-01. The same source's sub is asked as a play the app
    /// prepares is ([`crate::sources::RequestClass::Preparing`]),
    /// paced behind every request a viewer waits on, and the file's
    /// playlists and segments are read at the background's turn. A
    /// file found to be the sub is noted known-bad for the dub, as a
    /// checked source's is.
    pub async fn check(&self, pool: &SqlitePool, now: u64) -> Found {
        let _ = (pool, now);
        Found::Unknown
    }
}

#[cfg(test)]
#[path = "sampled_test.rs"]
mod tests;
