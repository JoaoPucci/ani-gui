//! The self-check of one sampled play (section 5.4): the full check of
//! section 5.2, run on the file a trusted source served for a dub, as
//! for a source whose dub is checked, after the play has started and
//! behind everything a viewer waits on, its reads given
//! [`SAMPLE_READS`].

use std::sync::Arc;

use super::install::{Found, Hit};
use super::kept::{self, FileKey, Kept};
use super::{judge_trusting, Judged, Judging};
use crate::cache::SqlitePool;
use crate::sources::notes::Spot;
use crate::sources::{Budget, Cx, EpisodeAsk, RequestClass, Served, ShowQuery, SiteAccess, Source};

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
    /// Whether the play asked the source's site, or walked it closed:
    /// the check asks the sub as the play asked the dub.
    pub site: SiteAccess,
}

/// How long the sampled check's reads have together of the host's
/// time, all but the wait for the sub: nobody waits on it. The turns it
/// waits at the background's turn beside a player filling its buffer,
/// which can take the host's turns for minutes, are not counted, as a
/// play's are not ([`crate::sources::dub::READS`]).
pub const SAMPLE_READS: std::time::Duration = std::time::Duration::from_secs(5 * 60);

/// The most the sampled check takes in all, by the clock on the wall:
/// twice [`SAMPLE_READS`], for a check whose reads wait their turns at
/// the host's budget behind a player that never stops asking. Out of
/// it, the check says nothing.
pub const SAMPLE_WALL: std::time::Duration = std::time::Duration::from_secs(10 * 60);

impl Sample {
    /// The full check of the sampled file, at `now`, in seconds since
    /// 1970-01-01. The same source's sub is asked as a play the app
    /// prepares is ([`crate::sources::RequestClass::Preparing`]),
    /// paced behind every request a viewer waits on, and the file's
    /// playlists and segments are read at the background's turn. A
    /// file found to be the sub is noted known-bad for the dub, as a
    /// checked source's is.
    pub async fn check(&self, pool: &SqlitePool, now: u64) -> Found {
        let ask = EpisodeAsk {
            budget: Budget {
                first_answer: None,
                ..self.ask.budget
            },
            ..self.ask.clone()
        };
        let judging = Judging {
            pool,
            source: self.source.as_ref(),
            cx: Cx {
                class: RequestClass::Preparing,
                site: self.site,
            },
            show: &self.show,
            ask: &ask,
            spot: self.spot.as_ref(),
            now,
            reads: SAMPLE_READS,
        };
        // Nothing waits on the check, and nothing above it ends it: a
        // read held at the host's budget for good still ends here.
        let judging =
            tokio::time::timeout(SAMPLE_WALL, judge_trusting(&judging, &self.served, false));
        let Ok(judgment) = judging.await else {
            return Found::Unknown;
        };
        match judgment.judged {
            Judged::NotADub { .. } => Found::Hit(Hit {
                at: now,
                kitsu_id: self.show.kitsu_id.clone(),
                title: self.show.title.clone(),
                episode: self.ask.episode.clone(),
            }),
            Judged::Plays if self.kept(pool) == Some(Kept::Real) => Found::Clean,
            Judged::Plays => Found::Unknown,
        }
    }

    /// What is kept of the sampled file now.
    fn kept(&self, pool: &SqlitePool) -> Option<Kept> {
        kept::read(pool, &self.file())
    }

    /// Whether the file was counted by the self-check before.
    #[must_use]
    pub fn counted(&self, pool: &SqlitePool) -> bool {
        kept::counted(pool, &self.file())
    }

    /// Mark the file counted, and say whether it was not yet
    /// ([`kept::mark_counted`]).
    #[must_use]
    pub fn first_counted(&self, pool: &SqlitePool) -> bool {
        kept::mark_counted(pool, &self.file())
    }

    /// Take the file's counted mark off ([`kept::unmark_counted`]).
    pub fn uncount(&self, pool: &SqlitePool) {
        kept::unmark_counted(pool, &self.file());
    }

    /// Where the file's verdict is kept.
    fn file(&self) -> FileKey<'_> {
        FileKey {
            source: self.source.descriptor().id,
            kitsu_id: &self.show.kitsu_id,
            episode: &self.ask.episode,
            file: &self.served.stream.url,
        }
    }
}

#[cfg(test)]
#[path = "sampled_test.rs"]
mod tests;
