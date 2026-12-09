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
//! nothing is said of it. One episode asked for that way has no
//! answer yet: the addresses a source remembers are not kept, and
//! [`ListingSource::resolve`] marks where they will be read.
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
use crate::scraper::provider::{ProviderId, ResolvedStream};
use crate::sources::health::{Failure, Outcome};

#[path = "listing_row.rs"]
mod row;

use row::{
    entry, failure, first_answer_within, kind_named, listed_row, priority, question, read,
    the_copy_asked, unanswered,
};

/// A source with a list of shows of its own, asked through the
/// released resolver's provider `provider`.
pub struct ListingSource {
    state: Arc<AppState>,
    descriptor: &'static Descriptor,
    provider: ProviderId,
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
        }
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

    /// Its gate's word: any response from its site since the app
    /// started.
    fn heard_this_launch(&self) -> bool {
        providers::gate_of(&self.state, self.provider).has_heard()
    }

    async fn measure(&self, _cx: &Cx, served: &Served) -> Option<f64> {
        let client = providers::client_for(
            &self.state,
            self.provider,
            crate::scraper::gate::ScrapePriority::Interactive,
        )
        .ok()?;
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
        let asked = question(cx, show, audio, ceiling);
        match crate::commands::availability_flight::check_shared(&self.state, asked).await {
            Ok(answer) => read(&answer, self.provider),
            Err(error) => Err(unanswered(error)),
        }
    }

    async fn resolve(
        &self,
        cx: &Cx,
        show: &ShowQuery,
        ask: &EpisodeAsk,
    ) -> Result<Served, SourceError> {
        if cx.site == SiteAccess::Closed {
            // Where the addresses this source remembers will be read:
            // an episode played before is served from them with the
            // site down. Until they are kept there is nothing to
            // answer from.
            return Err(SourceError::Inconclusive);
        }
        let state: &AppState = &self.state;
        let mode = ask.audio.mode();
        let locale = crate::config::read_config(&state.config_path)
            .unwrap_or_default()
            .locale;
        let kitsu_id = entry(show);
        let tail = crate::commands::kitsu_tail::KitsuTail::for_entry(state, kitsu_id);
        let recorder = crate::commands::listing_tags::Recorder::new(state);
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
                // Another copy served in place of the one named: the
                // copy named does not have the episode.
                if !the_copy_asked(ask.version.as_deref(), served.version) {
                    return Err(SourceError::NoSuchEpisode);
                }
                let listed = listed_row(&served, &ask.episode);
                Ok(Served {
                    stream: ResolvedStream {
                        url: served.master_url,
                        referer: served.referer,
                        subtitles: served.subtitles,
                    },
                    length_secs: None,
                    audio_languages: Vec::new(),
                    listed: Some(listed),
                })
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
                match &failed {
                    // A paced request out of time may never have left
                    // the app's own pacing.
                    SourceError::Unreachable(crate::error::AniError::Timeout)
                        if cx.class.paced() => {}
                    SourceError::Unreachable(error) => {
                        self.told(crate::sources::health::failure_of(error));
                    }
                    SourceError::Inconclusive => {}
                    _ => self.told(None),
                }
                Err(failed)
            }
        }
    }
}

/// What the viewer wants of a listing's subtitles: the choice picked
/// on the show and the app's language from the ask, the language
/// `configured` (`config.toml`'s) when the ask names none.
#[must_use]
pub(crate) fn wanted<'a>(
    captions: &'a crate::sources::Captions,
    configured: &'a str,
) -> crate::scraper::track_preference::Wanted<'a> {
    crate::scraper::track_preference::Wanted {
        remembered: captions.remembered.as_deref().filter(|c| *c != "off"),
        locale: if captions.locale.is_empty() {
            configured
        } else {
            &captions.locale
        },
    }
}

#[cfg(test)]
#[path = "listing_test.rs"]
mod tests;

#[cfg(test)]
#[path = "listing_budget_test.rs"]
mod budget_tests;

#[cfg(test)]
#[path = "listing_prop_test.rs"]
mod prop_tests;

#[cfg(test)]
#[path = "listing_copies_test.rs"]
mod copies_tests;
