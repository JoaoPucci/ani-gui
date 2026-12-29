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
//! What the site said is kept as the source's own facts ([`kept`],
//! [`crate::sources::notes`]), and every request's outcome is
//! recorded as the source's health
//! ([`crate::sources::health::record`]), but for a failure no viewer
//! waits on ([`crate::sources::health::failure_counts`]). A site
//! closed to requests ([`SiteAccess::Closed`]) is answered from those
//! facts alone.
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
use crate::foundation::witness::Witness;
use crate::sources::by_number::kept;
use crate::sources::by_number::site::Pages;
use crate::sources::facts::{self, ShowScope};
use crate::sources::{
    Audio, Ceiling, Cx, Descriptor, EpisodeAsk, Filing, Numbered, Served, ShowQuery, SiteAccess,
    Source, SourceError, SourceId, Survey,
};

#[path = "source_has.rs"]
mod has;
#[path = "source_play.rs"]
mod play;
#[path = "source_reask.rs"]
mod reask;
#[path = "source_survey.rs"]
mod survey;
#[cfg(test)]
use survey::within;
#[path = "source_told.rs"]
mod told;
#[path = "source_with.rs"]
mod with;

/// A source asked by MyAnimeList number.
pub struct ByNumber {
    descriptor: &'static Descriptor,
    pages: Arc<dyn Pages>,
    pool: SqlitePool,
    clock: fn() -> u64,
    files: Option<Arc<dyn crate::sources::dub::StreamFiles>>,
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
            files: None,
        }
    }

    fn now(&self) -> u64 {
        (self.clock)()
    }

    fn scope<'a>(&self, show: &'a ShowQuery, audio: Audio) -> ShowScope<'a> {
        ShowScope::new(self.descriptor.id, &show.kitsu_id, audio)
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

/// The show's place on `entry`, its MyAnimeList entry: where its
/// first episode stands there, which its kept facts are keyed by.
fn place(show: &ShowQuery, entry: u32) -> kept::Place {
    let first = match show.filing {
        Filing::Shared { lead, .. } => lead.saturating_add(1),
        _ => 1,
    };
    kept::Place { entry, first }
}

/// Whether the show is finished: "carried" lasts a month for one, and
/// a day for any other.
fn finished(show: &ShowQuery) -> bool {
    show.status.as_deref() == Some("finished")
}

/// Whether kept facts may answer `cx`: always for a site closed to
/// requests, and otherwise unless it is a check again
/// ([`crate::sources::RequestClass::kept_answers`]).
const fn kept_answers(cx: &Cx) -> bool {
    matches!(cx.site, SiteAccess::Closed) || cx.class.kept_answers()
}

#[async_trait::async_trait]
impl Source for ByNumber {
    fn descriptor(&self) -> &'static Descriptor {
        self.descriptor
    }

    fn files(&self) -> Option<Arc<dyn crate::sources::dub::StreamFiles>> {
        self.files.clone()
    }

    /// Numbered from the show's place on its MyAnimeList entry, where
    /// [`Self::resolve`] keeps them; none for an episode with no place.
    fn spot(
        &self,
        show: &ShowQuery,
        audio: Audio,
        episode: u32,
    ) -> Option<crate::sources::notes::Spot> {
        let (entry, _) = at(show, episode).ok()?;
        Some(crate::sources::notes::Spot {
            source: self.descriptor.id,
            kitsu_id: show.kitsu_id.clone(),
            audio,
            at: place(show, entry).named(),
            episode,
        })
    }

    async fn measure(&self, _cx: &Cx, served: &Served) -> Option<f64> {
        self.pages.length(&served.stream).await
    }

    async fn carries(&self, cx: &Cx, show: &ShowQuery, audio: Audio) -> Result<bool, SourceError> {
        let (entry, first) = at(show, 1)?;
        let scope = self.scope(show, audio);
        if kept_answers(cx) {
            if let Some(carried) = kept::carried(&self.pool, &scope, place(show, entry), self.now())
            {
                return Ok(carried);
            }
        }
        if cx.site == SiteAccess::Closed {
            return Err(SourceError::Inconclusive);
        }
        let has = self.heard(cx, self.pages.has(entry, first, audio).await)?;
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

    async fn has_episode(
        &self,
        cx: &Cx,
        show: &ShowQuery,
        audio: Audio,
        episode: u32,
        within: std::time::Duration,
    ) -> Result<bool, SourceError> {
        self.has_one(cx, show, audio, episode, within).await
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
        self.heard(cx, self.pages.has(entry, episode, Audio::Sub).await)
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
#[path = "source_budget_test.rs"]
mod budget_tests;

#[cfg(test)]
#[path = "source_resolve_test.rs"]
mod resolve_tests;

#[cfg(test)]
#[path = "source_prop_test.rs"]
mod prop_tests;

#[cfg(test)]
#[path = "source_has_test.rs"]
mod has_tests;

#[cfg(test)]
#[path = "source_card_health_test.rs"]
mod card_health_tests;

#[cfg(test)]
#[path = "source_prepared_health_test.rs"]
mod prepared_health_tests;
