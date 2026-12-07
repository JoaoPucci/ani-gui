//! A source asked by number, as a source: each source the registry
//! asks by number is one instance of [`ByNumber`], over the pages of
//! its own site.
//!
//! Every question is turned into a MyAnimeList entry and an episode
//! of it by the show's filing ([`ShowQuery::numbered`]), or answered
//! without a request: a show with no number, or whose filing explains
//! nothing, is not carried; an episode that is not the show's on its
//! entry is no such episode; a filing nobody could read settles
//! nothing. No rating is read: a request names an entry, an episode
//! and an audio, and nothing else.
//!
//! What the site said is kept as the source's own facts
//! ([`kept`], [`notes`]), and every request's outcome is recorded as
//! the source's health ([`health::record`]). A site closed to requests
//! ([`SiteAccess::Closed`]) is answered from those facts alone.
//!
//! How a site's "no" is read: each site answers one card for a show
//! it does not carry, an episode it lacks and an audio it lacks, so
//! one "no" cannot say which. Whether the show is carried is asked of
//! its first episode, and kept. A "no" for another episode is then
//! "no such episode" when the show is carried and "not carried" when
//! it is not, the first episode asked once when nothing kept says.
//! So a show whose first episode alone a site lacks is read as not
//! carried there, until that answer expires.

use std::sync::Arc;

use crate::cache::SqlitePool;
use crate::error::AniError;
use crate::foundation::witness::Witness;
use crate::sources::by_number::kept;
use crate::sources::by_number::site::Pages;
use crate::sources::facts::{self, ShowScope};
use crate::sources::health::{self, Outcome};
use crate::sources::{
    notes, Audio, Ceiling, Cx, Descriptor, EpisodeAsk, Filing, Numbered, Served, ShowQuery,
    SiteAccess, Source, SourceError, SourceId, Survey,
};

#[path = "source_play.rs"]
mod play;
#[path = "source_survey.rs"]
mod survey;

/// A source asked by MyAnimeList number.
pub struct ByNumber {
    descriptor: &'static Descriptor,
    pages: Arc<dyn Pages>,
    pool: SqlitePool,
    clock: fn() -> u64,
}

impl ByNumber {
    /// The source `descriptor` describes, asking its site through
    /// `pages` and keeping its facts in `pool`.
    #[must_use]
    pub fn new(descriptor: &'static Descriptor, pages: Arc<dyn Pages>, pool: SqlitePool) -> Self {
        Self {
            descriptor,
            pages,
            pool,
            clock: facts::now,
        }
    }

    /// The source, reading the present moment from `clock` rather
    /// than the wall clock.
    #[must_use]
    pub fn with_clock(self, clock: fn() -> u64) -> Self {
        Self { clock, ..self }
    }

    fn now(&self) -> u64 {
        (self.clock)()
    }

    fn scope<'a>(&self, show: &'a ShowQuery, audio: Audio) -> ShowScope<'a> {
        ShowScope::new(self.descriptor.id, &show.kitsu_id, audio)
    }

    /// `answer`, from one request to the site, as the source gives
    /// it, with its outcome recorded as the source's health.
    fn heard<T>(&self, answer: Result<T, AniError>) -> Result<T, SourceError> {
        match answer {
            Ok(value) => {
                self.answered();
                Ok(value)
            }
            Err(error) => Err(self.failed(error)),
        }
    }

    /// Record that the site answered.
    fn answered(&self) {
        health::record(
            &self.pool,
            self.descriptor.id,
            Outcome::Answered,
            self.now(),
        );
    }

    /// `error`, from a request to the site, as the source gives it: a
    /// failure of the site's counts against the source and is
    /// [`SourceError::Unreachable`]; anything else settles nothing and
    /// counts for nothing.
    fn failed(&self, error: AniError) -> SourceError {
        match health::failure_of(&error) {
            Some(failure) => {
                let now = self.now();
                health::record(
                    &self.pool,
                    self.descriptor.id,
                    Outcome::Failed(failure),
                    now,
                );
                SourceError::Unreachable(error)
            }
            None => SourceError::Inconclusive,
        }
    }

    /// Keep what the site said of the show's first episode.
    fn learned_first(&self, scope: &ShowScope<'_>, show: &ShowQuery, entry: u32, has: bool) {
        let now = self.now();
        kept::keep_carried(&self.pool, scope, entry, has, finished(show), now);
        if has {
            kept::widen(&self.pool, scope, entry, 1, None);
            notes::note_there(&self.pool, scope, 1);
        } else {
            notes::note_not_there(&self.pool, scope, 1, now);
        }
    }

    /// Keep that the site was seen with the show's episode `episode`.
    fn seen(&self, scope: &ShowScope<'_>, show: &ShowQuery, entry: u32, episode: u32) {
        let now = self.now();
        kept::widen(&self.pool, scope, entry, episode, None);
        if kept::carried(&self.pool, scope, entry, now) != Some(true) {
            kept::keep_carried(&self.pool, scope, entry, true, finished(show), now);
        }
        notes::note_there(&self.pool, scope, episode);
    }
}

/// Where the show's episode `episode` is asked for, as the entry and
/// the entry's number for it, or the answer that needs no request.
fn at(show: &ShowQuery, episode: u32) -> Result<(u32, u32), SourceError> {
    match show.numbered(episode) {
        Numbered::At { entry, episode } => Ok((entry, episode)),
        Numbered::NoSuchEpisode => Err(SourceError::NoSuchEpisode),
        Numbered::Nowhere => Err(SourceError::NotCarried),
        Numbered::Unread => Err(SourceError::Inconclusive),
    }
}

/// Whether the show is finished: "carried" lasts a month for one, and
/// a day for any other.
fn finished(show: &ShowQuery) -> bool {
    show.status.as_deref() == Some("finished")
}

/// Whether kept facts may answer `cx`: always for a site closed to
/// requests, and otherwise unless a viewer asked to check again.
const fn kept_answers(cx: &Cx) -> bool {
    matches!(cx.site, SiteAccess::Closed) || cx.class.kept_answers()
}

#[async_trait::async_trait]
impl Source for ByNumber {
    fn descriptor(&self) -> &'static Descriptor {
        self.descriptor
    }

    async fn carries(&self, cx: &Cx, show: &ShowQuery, audio: Audio) -> Result<bool, SourceError> {
        let (entry, first) = at(show, 1)?;
        let scope = self.scope(show, audio);
        if kept_answers(cx) {
            if let Some(carried) = kept::carried(&self.pool, &scope, entry, self.now()) {
                return Ok(carried);
            }
        }
        if cx.site == SiteAccess::Closed {
            return Err(SourceError::Inconclusive);
        }
        let has = self.heard(self.pages.has(entry, first, audio).await)?;
        self.learned_first(&scope, show, entry, has);
        Ok(has)
    }

    async fn survey(
        &self,
        cx: &Cx,
        show: &ShowQuery,
        audio: Audio,
        ceiling: Ceiling,
    ) -> Result<Survey, SourceError> {
        self.surveyed(cx, show, audio, ceiling).await
    }

    async fn resolve(
        &self,
        cx: &Cx,
        show: &ShowQuery,
        ask: &EpisodeAsk,
    ) -> Result<Served, SourceError> {
        self.played(cx, show, ask).await
    }
}

#[async_trait::async_trait]
impl Witness for ByNumber {
    fn id(&self) -> SourceId {
        self.descriptor.id
    }

    async fn holds(&self, cx: &Cx, entry: u32, episode: u32) -> Result<bool, SourceError> {
        if cx.site == SiteAccess::Closed {
            return Err(SourceError::Inconclusive);
        }
        self.heard(self.pages.has(entry, episode, Audio::Sub).await)
    }
}

/// The part of a shared entry that is the show's bounds how far a
/// walk asks; a ceiling bounds it otherwise.
fn cap(show: &ShowQuery, ceiling: Ceiling) -> Option<u32> {
    let ceiling = crate::sources::by_number::reach::asked_up_to(ceiling);
    match show.filing {
        Filing::Shared { count, .. } => Some(ceiling.map_or(count, |c| c.min(count))),
        _ => ceiling,
    }
}

#[cfg(test)]
#[path = "source_test.rs"]
mod tests;

#[cfg(test)]
#[path = "source_resolve_test.rs"]
mod resolve_tests;
