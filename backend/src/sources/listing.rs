//! A source that has a list of shows of its own, asked through the
//! released resolver.
//!
//! Such a source is found the released way: its list is searched by
//! the show's titles, a listing is picked, and the episodes are that
//! listing's rows. All of that is the resolver's, written and
//! measured before there was a contract, and [`ListingSource`] puts
//! the contract's three questions to it without redoing any of it:
//!
//! - **How far it goes** is the released check
//!   ([`crate::commands::availability`]), with its picker, its gate on
//!   adult content, its shared walk and the row it keeps. The row is
//!   the source's kept fact, under the key the released app wrote it
//!   under, so what a viewer's app learned before the video sources
//!   existed is what this source knows on its first launch with them.
//! - **One episode** is the released resolve
//!   ([`crate::commands::play_native_resolve`]) asked of this
//!   source's provider alone, which keeps the order it tries the
//!   listed servers in.
//!
//! Not allowed to contact its site ([`SiteAccess::Closed`]), the
//! source answers from the kept row and makes no request. With no row
//! it answers [`SourceError::Inconclusive`]: nothing was asked, so
//! nothing is said of it. One episode asked for that way is served
//! from what the source remembers ([`Memory`]), when it remembers
//! anything that serves it, and is otherwise inconclusive too. With
//! the site open, the memory is asked first for what only the
//! source's list knows of.
//!
//! Nothing here names a source. The registry says which sources are
//! asked this way and through which provider.
//!
//! **One list at a time.** The released check walks the state's
//! providers and keeps one row per show and audio, naming the
//! provider whose word it is. This source reads that row only as its
//! own provider's word, which with one listing provider, as shipped,
//! is every row. A second source with a list would need the check
//! asked of one provider and a row per provider before both could be
//! switched on.

use std::sync::Arc;

use async_trait::async_trait;

use super::{
    Audio, Ceiling, Cx, Descriptor, EpisodeAsk, RequestClass, Served, ShowQuery, SiteAccess,
    Source, SourceError, Survey,
};
use crate::app::AppState;
use crate::commands::availability::{self, ResolveVerdict, RowAtStart};
use crate::commands::play_native_resolve::NativeResolveRequest;
use crate::commands::play_native_versions::VersionKind;
use crate::commands::providers::{self, ResolveAttempt};
use crate::scraper::provider::ProviderId;
use crate::sources::health::{Failure, Outcome};

#[path = "listing_row.rs"]
mod row;

#[path = "listing_answer.rs"]
mod answer;

#[path = "listing_memory.rs"]
mod memory;
pub use memory::Memory;

use row::{
    entry, failure, first_answer_within, kind_named, priority, question, read, unanswered, wanted,
};

/// A source with a list of shows of its own, asked through the
/// released resolver's provider `provider`.
pub struct ListingSource {
    state: Arc<AppState>,
    descriptor: &'static Descriptor,
    provider: ProviderId,
    /// What the source remembers of the shows its list taught it, when
    /// it remembers anything ([`Self::with_memory`]).
    memory: Option<Arc<dyn Memory>>,
}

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
    async fn remembered(&self, show: &ShowQuery, ask: &EpisodeAsk) -> Option<Served> {
        self.memory.as_ref()?.serve(show, ask).await
    }

    /// Record in the source's health that its site answered (`None`)
    /// or failed as `failed` says.
    fn told(&self, failed: Option<Failure>) {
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
    fn kept(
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
}

#[async_trait]
impl Source for ListingSource {
    fn descriptor(&self) -> &'static Descriptor {
        self.descriptor
    }

    /// What it remembers it can play without its site, when it
    /// remembers anything.
    fn kept_playable(&self, show: &ShowQuery, audio: Audio) -> crate::sources::KeptPlayable {
        self.memory
            .as_ref()
            .map(|memory| memory.kept_playable(show, audio))
            .unwrap_or_default()
    }

    /// Its gate's word: any response from its site since the app
    /// started.
    fn heard_this_launch(&self) -> bool {
        providers::gate_of(&self.state, self.provider).has_heard()
    }

    async fn measure(&self, cx: &Cx, served: &Served) -> Option<f64> {
        // A stream its memory served is not its site's to measure.
        if let Some(memory) = &self.memory {
            if let Some(length) = memory.measure(served).await {
                return length;
            }
        }
        let client = providers::client_for(&self.state, self.provider, priority(cx.class)).ok()?;
        crate::scraper::hls::measured(
            &*client,
            &served.stream.url,
            served.stream.referer.as_deref(),
        )
        .await
        .ok()
        .flatten()
    }

    async fn carries(&self, cx: &Cx, show: &ShowQuery, audio: Audio) -> Result<bool, SourceError> {
        match self.survey(cx, show, audio, Ceiling::Unknown).await {
            Ok(survey) => Ok(survey.holds_anything()),
            Err(SourceError::NotCarried) => Ok(false),
            Err(other) => Err(other),
        }
    }

    async fn survey(
        &self,
        cx: &Cx,
        show: &ShowQuery,
        audio: Audio,
        ceiling: Ceiling,
    ) -> Result<Survey, SourceError> {
        if cx.site == SiteAccess::Closed {
            return self.kept(show, audio, cx.class);
        }
        // What the site's answer comes to is recorded in the source's
        // health as a play's is, at most once for the walk however
        // many surveys and lookups waited on it.
        let asked = question(cx, show, audio, ceiling);
        let asked_at = tokio::time::Instant::now();
        let walked =
            crate::commands::availability_flight::check_shared_claiming(&self.state, asked).await;
        let said = match walked.answer {
            Ok(answer) => read(&answer, self.provider),
            Err(error) => Err(unanswered(error)),
        };
        let heard = providers::gate_of(&self.state, self.provider).heard_since(asked_at);
        // The claim is taken only with something to record, so a
        // caller with nothing leaves it to the next.
        if let Some(told) = answer::surveyed(cx, &said, heard).filter(|_| walked.claim.take()) {
            self.told(told);
        }
        said
    }

    async fn resolve(
        &self,
        cx: &Cx,
        show: &ShowQuery,
        ask: &EpisodeAsk,
    ) -> Result<Served, SourceError> {
        if cx.site == SiteAccess::Closed {
            // With the site closed, what the source remembers is all
            // there is to serve from; nothing remembered says nothing.
            return self
                .remembered(show, ask)
                .await
                .ok_or(SourceError::Inconclusive);
        }
        if self
            .memory
            .as_ref()
            .is_some_and(|memory| memory.first(show, ask))
        {
            if let Some(served) = self.remembered(show, ask).await {
                return Ok(served);
            }
        }
        let state: &AppState = &self.state;
        let mode = ask.audio.mode();
        let locale = crate::config::read_config(&state.config_path)
            .unwrap_or_default()
            .locale;
        let kitsu_id = entry(show);
        let tail = crate::commands::kitsu_tail::KitsuTail::for_entry(state, kitsu_id);
        let recorder = crate::commands::listing_tags::Recorder::new(state).learning_for(kitsu_id);
        let request = NativeResolveRequest {
            title: &show.title,
            alt_titles: &show.aliases,
            episode: &ask.episode,
            mode,
            quality: &ask.quality,
            wanted: wanted(&ask.captions, &locale),
            expected_count: show.episode_count,
            year: show.year,
            subtype: show.subtype.as_deref(),
            // No copy named is the numbered copy, the standard one:
            // the released resolve's own default is the uncensored.
            version: ask
                .version
                .as_deref()
                .map_or(Some(VersionKind::Standard), kind_named),
            stamps_beside: Some(&state.history_path),
            tail: tail
                .as_ref()
                .map(|t| t as &dyn crate::commands::play_native_appended::TailSource),
            heard: Some(&recorder),
        };
        let at_start = RowAtStart::read(state, kitsu_id, mode).await;
        // The request a stamp put right below serves: a show removed
        // from history since this resolve began is not stamped. The
        // released play's guard begins with the request; this one
        // begins after the catalogue read and any source asked before
        // this one. A removal in between is missed, and the numbering
        // it took is written back as the next play of the show would
        // write it, from the same listing.
        let asked = crate::history::guard::Asked::now(&state.history_path, kitsu_id);
        let mut attempt = ResolveAttempt {
            request,
            on_progress: &mut |_| {},
            answered_by: None,
        };
        let priority = priority(cx.class);
        let gate = providers::gate_of(state, self.provider);
        let asked_at = tokio::time::Instant::now();
        // This source's provider alone: another source's stream is
        // not this one's to serve.
        let walking = providers::with_failover(
            std::slice::from_ref(&self.provider),
            at_start.remembered().filter(|p| *p == self.provider),
            priority,
            ask.budget.total,
            ask.budget.total,
            |provider| providers::client_for(state, provider, priority),
            |provider| providers::gate_of(state, provider),
            &mut attempt,
        );
        let Some(walked) = first_answer_within(walking, ask.budget.first_answer, || {
            gate.heard_since(asked_at)
        })
        .await
        else {
            // The site sent nothing in its first-answer window. A
            // paced request may not have been sent at all.
            if !cx.class.paced() {
                self.told(Some(Failure::AtOnce));
            }
            return Err(SourceError::Unreachable(crate::error::AniError::Timeout));
        };
        // What the resolve learned of the show is kept as the check
        // keeps it, so the row stays this source's freshest word.
        match walked {
            Ok(attempted) => {
                let served = attempted.value;
                // As the released resolve does: a stamp an earlier
                // version wrote by a row's former tag is put right from
                // the listing paid for, before the row a check would
                // take instead of fetching the listing.
                crate::commands::play_native_record::stamp_numbering(state, &served, asked);
                availability::stamp_after_native(
                    state,
                    kitsu_id,
                    mode,
                    &at_start,
                    ResolveVerdict::served(
                        attempted.provider,
                        served.episode_cap,
                        &served.extra_tags,
                    )
                    .with_versions(&served.versions)
                    .with_played(served.version)
                    .with_count_unread(served.unread_past.is_some()),
                )
                .await;
                self.told(None);
                Ok(answer::served(served, ask))
            }
            Err(failed) => {
                if failed.clean_miss {
                    availability::stamp_after_native(
                        state,
                        kitsu_id,
                        mode,
                        &at_start,
                        ResolveVerdict::missed(attempt.answered_by),
                    )
                    .await;
                }
                let failed = failure(failed);
                if let Some(told) = answer::told(cx, &failed) {
                    self.told(told);
                }
                Err(failed)
            }
        }
    }
}

#[cfg(test)]
#[path = "listing_test.rs"]
mod tests;

#[cfg(test)]
#[path = "listing_budget_test.rs"]
mod budget_tests;

#[cfg(test)]
#[path = "listing_health_test.rs"]
mod health_tests;

#[cfg(test)]
#[path = "listing_prop_test.rs"]
mod prop_tests;

#[cfg(test)]
#[path = "listing_copies_test.rs"]
mod copies_tests;

#[cfg(test)]
#[path = "listing_numbering_test.rs"]
mod numbering_tests;
