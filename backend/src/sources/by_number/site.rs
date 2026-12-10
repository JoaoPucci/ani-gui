//! The pages a source asked by number reads: the seam between the
//! source and its site.
//!
//! [`Pages`] is everything a source asks of its site, one request (or
//! one play's few) at a time: whether the site has one episode of one
//! MyAnimeList entry in one audio, and the episode's stream. The
//! direct client is the production implementation. Anything that has
//! to stand between the source and its site, a pacer that spaces the
//! requests of a walk included, is a [`Pages`] wrapping another.

use crate::error::AniError;
use crate::scraper::direct::{DirectClient, Stage, Staged};
use crate::scraper::fetch::Fetch;
use crate::scraper::provider::ResolvedStream;
use crate::sources::Audio;

/// What a source asked by number asks its site.
#[async_trait::async_trait]
pub trait Pages: Send + Sync {
    /// Whether the site has episode `episode` of MyAnimeList entry
    /// `entry` in `audio`.
    ///
    /// # Errors
    /// Whatever left the episode unknown, as the failure it was.
    async fn has(&self, entry: u32, episode: u32, audio: Audio) -> Result<bool, AniError>;

    /// The stream of episode `episode` of MyAnimeList entry `entry`
    /// in `audio` at `quality`, or `None` when the site has nothing
    /// at the address.
    ///
    /// # Errors
    /// Whatever kept the stream from being had, with the stage it
    /// failed at: the site's own pages, or the stream they named.
    async fn resolve(
        &self,
        entry: u32,
        episode: u32,
        audio: Audio,
        quality: &str,
    ) -> Result<Option<ResolvedStream>, Staged>;

    /// [`Self::has`], cut at `by`: a cut is the site not answering,
    /// [`AniError::Timeout`].
    async fn has_by(
        &self,
        entry: u32,
        episode: u32,
        audio: Audio,
        by: tokio::time::Instant,
    ) -> Result<bool, AniError> {
        tokio::time::timeout_at(by, self.has(entry, episode, audio))
            .await
            .unwrap_or(Err(AniError::Timeout))
    }

    /// [`Self::resolve`], cut at `by`: a cut is the site not answering
    /// its page, [`AniError::Timeout`] at [`Stage::Page`].
    async fn resolve_by(
        &self,
        entry: u32,
        episode: u32,
        audio: Audio,
        quality: &str,
        by: tokio::time::Instant,
    ) -> Result<Option<ResolvedStream>, Staged> {
        tokio::time::timeout_at(by, self.resolve(entry, episode, audio, quality))
            .await
            .unwrap_or(Err(Staged {
                stage: Stage::Page,
                error: AniError::Timeout,
            }))
    }

    /// The stream the site's page at `url`, an address another
    /// catalogue listed for this site, plays at `quality`, or `None`
    /// when the page says the address is gone. The page is asked as
    /// that catalogue's own play asks it, `listed_by` its `Referer`. A
    /// site that reads no such address refuses it, which is the
    /// default.
    ///
    /// # Errors
    /// Whatever kept the stream from being had, with the stage it
    /// failed at.
    async fn resolve_at(
        &self,
        url: &str,
        quality: &str,
        listed_by: &str,
    ) -> Result<Option<ResolvedStream>, Staged> {
        let _ = (quality, listed_by);
        Err(Staged {
            stage: Stage::Page,
            error: AniError::ParseFailed {
                detail: format!("no reader for the address {url}"),
            },
        })
    }

    /// How long `stream` plays, in seconds, measured from its playlist
    /// ([`crate::scraper::hls::measured`]). `None` when it cannot be
    /// read.
    async fn length(&self, stream: &ResolvedStream) -> Option<f64> {
        let _ = stream;
        None
    }
}

#[async_trait::async_trait]
impl<F: Fetch> Pages for DirectClient<F> {
    async fn has(&self, entry: u32, episode: u32, audio: Audio) -> Result<bool, AniError> {
        let answer = Self::has(self, entry, episode, audio.mode()).await;
        admitted(answer, self.transport().awaiting_admission())
    }

    async fn resolve(
        &self,
        entry: u32,
        episode: u32,
        audio: Audio,
        quality: &str,
    ) -> Result<Option<ResolvedStream>, Staged> {
        let answer = self
            .resolve_staged(entry, episode, audio.mode(), quality)
            .await;
        let awaiting = self.transport().awaiting_admission();
        answer.map_err(|Staged { stage, error }| Staged {
            stage,
            error: held(error, awaiting),
        })
    }

    /// Cut at `by`; a cut while the request waits on the app's own
    /// gate is the gate's refusal, not the site's silence ([`held`]).
    async fn has_by(
        &self,
        entry: u32,
        episode: u32,
        audio: Audio,
        by: tokio::time::Instant,
    ) -> Result<bool, AniError> {
        let answer = tokio::time::timeout_at(by, Self::has(self, entry, episode, audio.mode()))
            .await
            .unwrap_or(Err(AniError::Timeout));
        admitted(answer, self.transport().awaiting_admission())
    }

    /// Cut at `by`, as [`Self::has_by`] is.
    async fn resolve_by(
        &self,
        entry: u32,
        episode: u32,
        audio: Audio,
        quality: &str,
        by: tokio::time::Instant,
    ) -> Result<Option<ResolvedStream>, Staged> {
        let answer = self
            .resolve_staged_by(entry, episode, audio.mode(), quality, by)
            .await;
        let awaiting = self.transport().awaiting_admission();
        answer.map_err(|Staged { stage, error }| Staged {
            stage,
            error: held(error, awaiting),
        })
    }

    async fn resolve_at(
        &self,
        url: &str,
        quality: &str,
        listed_by: &str,
    ) -> Result<Option<ResolvedStream>, Staged> {
        let answer = self.resolve_at_staged(url, quality, listed_by).await;
        let awaiting = self.transport().awaiting_admission();
        answer.map_err(|Staged { stage, error }| Staged {
            stage,
            error: held(error, awaiting),
        })
    }

    async fn length(&self, stream: &ResolvedStream) -> Option<f64> {
        self.measured(stream).await
    }
}

/// `answer`, a read the client cut off at its allowance, as whose
/// failure it was: the app's own gate's when the gate in front of the
/// transport was still holding the request (`awaiting`), so no site
/// saw it, and the site's otherwise. The gate's counts against no
/// source ([`crate::sources::health::failure_of`]).
pub(crate) fn admitted<T>(answer: Result<T, AniError>, awaiting: bool) -> Result<T, AniError> {
    answer.map_err(|error| held(error, awaiting))
}

/// `error` as [`admitted`] reads it.
fn held(error: AniError, awaiting: bool) -> AniError {
    match error {
        AniError::Timeout if awaiting => AniError::GateRefused,
        other => other,
    }
}

#[cfg(test)]
#[path = "site_test.rs"]
mod tests;
