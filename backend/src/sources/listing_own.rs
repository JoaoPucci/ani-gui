//! The listing source's own steps: building it, what its memory
//! answers before its site, recording its health, and reading its kept
//! row.

use std::sync::Arc;

use super::row::{entry, read};
use super::{ListingSource, Memory};
use crate::app::AppState;
use crate::commands::availability;
use crate::scraper::provider::ProviderId;
use crate::sources::health::{Failure, Outcome};
use crate::sources::{
    Audio, Cx, Descriptor, EpisodeAsk, KeptPlayable, RequestClass, Served, ShowQuery, SiteAccess,
    SourceError, Survey,
};

impl ListingSource {
    /// The source `descriptor` describes, asked through `provider`.
    #[must_use]
    pub const fn new(
        state: Arc<AppState>,
        descriptor: &'static Descriptor,
        provider: ProviderId,
    ) -> Self {
        Self {
            state,
            descriptor,
            provider,
            memory: None,
        }
    }

    /// This source, serving from `memory` what it remembers: all it is
    /// asked with its site closed, and asked first with the site open
    /// for what only its list knows of ([`Memory::first`]).
    #[must_use]
    pub fn with_memory(mut self, memory: Arc<dyn Memory>) -> Self {
        self.memory = Some(memory);
        self
    }

    /// `ask` of `show`, served from what the source remembers, when it
    /// remembers something that serves it.
    pub(super) async fn remembered(&self, show: &ShowQuery, ask: &EpisodeAsk) -> Option<Served> {
        self.memory.as_ref()?.serve(show, ask).await
    }

    /// Record in the source's health that its site answered (`None`)
    /// or failed as `failed` says.
    pub(super) fn told(&self, failed: Option<Failure>) {
        let outcome = failed.map_or(Outcome::Answered, Outcome::Failed);
        crate::sources::health::record(
            &self.state.cache_pool,
            self.descriptor.id,
            outcome,
            crate::sources::facts::now(),
        );
    }

    /// The source's kept row for `show` in `audio`, read as what the
    /// source says to a request of `class`. No request is made.
    ///
    /// A viewer's ask to check again is told the row that says the
    /// show is there past its window: it reaches a source closed to it
    /// only when the source cannot be asked or its site has just
    /// failed the ask, and what it is told then is read for what
    /// exists and cannot be played now, never for what plays.
    pub(super) fn kept(
        &self,
        show: &ShowQuery,
        audio: Audio,
        class: RequestClass,
    ) -> Result<Survey, SourceError> {
        let row = |id: &str| {
            availability::kept_row(&self.state, id, audio.mode()).or_else(|| {
                (class == RequestClass::Recheck)
                    .then(|| availability::seen_row(&self.state, id, audio.mode()))
                    .flatten()
            })
        };
        entry(show)
            .and_then(row)
            .map_or(Err(SourceError::Inconclusive), |row| {
                read(&row, self.provider)
            })
    }

    /// What the memory answers of `ask` before the site is asked, when
    /// it answers: with the site closed, whatever it serves, or that
    /// nothing it remembers settles anything; with the site open, what
    /// it serves of what only the source's list knows of
    /// ([`Memory::first`]). `None` leaves the ask to the site.
    pub(super) async fn memory_answer(
        &self,
        cx: &Cx,
        show: &ShowQuery,
        ask: &EpisodeAsk,
    ) -> Option<Result<Served, SourceError>> {
        if cx.site == SiteAccess::Closed {
            return Some(
                self.remembered(show, ask)
                    .await
                    .ok_or(SourceError::Inconclusive),
            );
        }
        let first = self.memory.as_ref()?.first(show, ask);
        if first {
            return self.remembered(show, ask).await.map(Ok);
        }
        None
    }

    /// The length of `served` when the source's memory served it,
    /// measured by the site that served it ([`Memory::measure`]).
    pub(super) async fn measured_from_memory(&self, served: &Served) -> Option<Option<f64>> {
        self.memory.as_ref()?.measure(served).await
    }

    /// What the source's memory can play of `show` in `audio` without
    /// its site; nothing without a memory.
    pub(super) fn kept_from_memory(&self, show: &ShowQuery, audio: Audio) -> KeptPlayable {
        self.memory
            .as_ref()
            .map(|memory| memory.kept_playable(show, audio))
            .unwrap_or_default()
    }
}
