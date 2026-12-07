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
    Source, SourceError, Survey, Version,
};
use crate::app::AppState;
use crate::commands::availability::{
    self, AvailabilityArgs, AvailabilityResponse, ResolveVerdict, RowAtStart, UnsettledReason,
};
use crate::commands::play_native_resolve::{NativeError, NativeResolveRequest, RESOLVE_DEADLINE};
use crate::commands::play_native_versions::VersionKind;
use crate::commands::providers::{self, ResolveAttempt};
use crate::error::AniError;
use crate::scraper::gate::ScrapePriority;
use crate::scraper::provider::{ProviderId, ResolvedStream};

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

    /// The source's kept row for `show` in `audio`, read as what the
    /// source says. No request is made.
    fn kept(&self, show: &ShowQuery, audio: Audio) -> Result<Survey, SourceError> {
        entry(show)
            .and_then(|id| availability::kept_row(&self.state, id, audio.mode()))
            .map_or(Err(SourceError::Inconclusive), |row| {
                read(&row, self.provider)
            })
    }
}

/// The priority the resolver's gate gives a request of `class`: a
/// card's check is paced behind everything a viewer waits on.
const fn priority(class: RequestClass) -> ScrapePriority {
    match class {
        RequestClass::CardCheck => ScrapePriority::Background,
        RequestClass::ViewerPlay | RequestClass::ShowPage | RequestClass::Recheck => {
            ScrapePriority::Interactive
        }
    }
}

/// The Kitsu entry `show` is, when it names one. The released check
/// and resolve keep what they learn by it, and keep nothing for a
/// show that names none.
fn entry(show: &ShowQuery) -> Option<&str> {
    Some(show.kitsu_id.as_str()).filter(|id| !id.is_empty())
}

/// The released check's question for `show` in `audio`.
///
/// The check sets how long it keeps its answer by the show's status,
/// which the ceiling stands in for: a counted show is finished, a
/// hinted one is on air, and one with neither is kept the shorter
/// time, as a show of unknown status is.
fn question(cx: &Cx, show: &ShowQuery, audio: Audio, ceiling: Ceiling) -> AvailabilityArgs {
    let status = match ceiling {
        Ceiling::Count(_) => Some("finished"),
        Ceiling::Hint(_) => Some("current"),
        Ceiling::Unknown => None,
    };
    AvailabilityArgs {
        title: show.title.clone(),
        mode: audio.mode().to_string(),
        alt_titles: show.aliases.clone(),
        episode_count: show.episode_count,
        year: show.year,
        subtype: show.subtype.clone(),
        kitsu_id: entry(show).map(str::to_string),
        status: status.map(str::to_string),
        background: matches!(priority(cx.class), ScrapePriority::Background),
        bypass_cache: !cx.class.kept_answers(),
    }
}

/// What an answer of the released check comes to as the word of the
/// source asked through `provider`.
///
/// # Errors
/// [`SourceError::NothingNamed`] for a refusal by name,
/// [`SourceError::Inconclusive`] for any other answer that is no
/// verdict and for a verdict that is another provider's or nobody's,
/// [`SourceError::NotCarried`] for a "no".
fn read(answer: &AvailabilityResponse, provider: ProviderId) -> Result<Survey, SourceError> {
    match answer.unsettled {
        Some(UnsettledReason::Refused) => return Err(SourceError::NothingNamed),
        Some(_) => return Err(SourceError::Inconclusive),
        None => {}
    }
    if answer.provider != Some(provider) {
        return Err(SourceError::Inconclusive);
    }
    if !answer.available {
        return Err(SourceError::NotCarried);
    }
    Ok(Survey {
        // A count taken off the search hit runs high for a show with
        // half episodes: it is no reading of the listing.
        reach: answer
            .episode_count
            .filter(|_| !answer.episode_count_approximate),
        extras: answer.extra_episodes.clone(),
        versions: answer
            .versions
            .iter()
            .map(|version| Version {
                label: version.kind.as_str().to_string(),
                key: version.show_key.clone(),
                in_audio: version.has_mode,
            })
            .collect(),
    })
}

/// The copy a label names, as the resolver knows copies.
fn kind_named(label: &str) -> Option<VersionKind> {
    [VersionKind::Standard, VersionKind::Uncensored]
        .into_iter()
        .find(|kind| kind.as_str() == label)
}

/// What a failed resolve comes to.
fn failure(failed: NativeError) -> SourceError {
    match failed.error {
        _ if failed.refused_by_name => SourceError::NothingNamed,
        AniError::EpisodeUnavailable => SourceError::NoSuchEpisode,
        AniError::NoResults if failed.clean_miss => SourceError::NotCarried,
        AniError::NoResults => SourceError::Inconclusive,
        error => SourceError::Unreachable(error),
    }
}

#[async_trait]
impl Source for ListingSource {
    fn descriptor(&self) -> &'static Descriptor {
        self.descriptor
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
            return self.kept(show, audio);
        }
        let asked = question(cx, show, audio, ceiling);
        match crate::commands::availability_flight::check_shared(&self.state, asked).await {
            Ok(answer) => read(&answer, self.provider),
            Err(error) => Err(SourceError::Unreachable(error)),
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
            wanted: crate::scraper::track_preference::Wanted {
                remembered: None,
                locale: &locale,
            },
            expected_count: show.episode_count,
            year: show.year,
            subtype: show.subtype.as_deref(),
            version: ask.version.as_deref().and_then(kind_named),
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
        // This source's provider alone: another source's stream is
        // not this one's to serve.
        let walked = providers::with_failover(
            std::slice::from_ref(&self.provider),
            at_start.remembered().filter(|p| *p == self.provider),
            priority,
            RESOLVE_DEADLINE,
            providers::PRIMARY_ATTEMPT_BUDGET,
            |provider| providers::client_for(state, provider, priority),
            |provider| providers::gate_of(state, provider),
            &mut attempt,
        )
        .await;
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
                Ok(Served {
                    stream: ResolvedStream {
                        url: served.master_url,
                        referer: served.referer,
                        subtitles: served.subtitles,
                    },
                    length_secs: None,
                    audio_languages: Vec::new(),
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
                Err(failure(failed))
            }
        }
    }
}

#[cfg(test)]
#[path = "listing_test.rs"]
mod tests;

#[cfg(test)]
#[path = "listing_prop_test.rs"]
mod prop_tests;
