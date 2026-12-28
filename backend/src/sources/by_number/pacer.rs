//! The pace a card's check asks a site at.
//!
//! A list of shows asks whether each card's show can be played, and a
//! site asked by number is asked once per card. How many such requests
//! a site takes at once is not measured. What is measured is a request
//! a second for minutes on end with no refusal, so a card's check asks
//! each site at that pace and no faster: one request in flight at a
//! time, each started at least [`CARD_SPACING`] after the one before,
//! in the order they were asked. A request is given [`CARD_BUDGET`]
//! from when it starts, and one that has not answered by then is the
//! site not answering ([`AniError::Timeout`]), which the card hears;
//! a card's check rests no site
//! ([`crate::sources::health::failure_counts`]). A request that
//! carries a deadline of its own is cut by the inner pages'
//! deadline-taking ask ([`Pages::has_by`]), which reads a
//! request the transport's own gate still held as that gate's refusal;
//! no transport of a source asked by number has such a gate
//! ([`crate::sources::registry::clients::pages_for`]).
//!
//! A request waiting its turn has not reached the site, and nothing
//! here cuts it but a deadline of its own (below): it waits until its
//! turn, or until whoever asked stops waiting and drops it, which leaves nothing said of the site
//! and nothing kept. So a request cut by its budget is always one the
//! site was sent, whatever other requests are waiting at that moment:
//! each request's cut is read from its own state, never from a flag
//! another request shares.
//!
//! [`Pages`] lets a caller hand a request a deadline of its own, as a
//! play does; a card's check hands none, so no caller does this
//! today, and it is here so that paced pages answer the whole
//! contract. Such a request waits its turn as any other. When its
//! deadline passes while it waits, or its turn could only come at or
//! after it, it is held
//! ([`AniError::GateRefused`]): the app's own hold, which counts against
//! no source ([`crate::sources::health::failure_of`]). Once sent it is
//! cut at the earlier of its deadline and the budget, as the site's
//! silence. A stream's length is read from the stream's own host, not
//! the site's pages, and waits for no turn.
//!
//! Each site has a pacer of its own ([`crate::provider_set::ProviderSet::pacer`]),
//! and only a card's check asks through it ([`Paced`]). A play, a
//! show's page and the walk of how far a source goes ask the site
//! directly, so none of them ever waits behind a card.

use std::future::Future;
use std::sync::Arc;
use std::time::Duration;

use tokio::time::Instant;

use crate::error::AniError;
use crate::scraper::direct::{Stage, Staged};
use crate::scraper::provider::ResolvedStream;
use crate::sources::by_number::site::Pages;
use crate::sources::Audio;

/// How long after one card's request starts the next may start.
pub const CARD_SPACING: Duration = Duration::from_secs(1);

/// How long a card's request is given, from when it starts.
pub const CARD_BUDGET: Duration = Duration::from_secs(6);

/// One site's pace for the requests of cards' checks.
#[derive(Debug)]
pub struct Pacer {
    /// Held by the request in flight; the moment the last one started.
    turn: tokio::sync::Mutex<Option<Instant>>,
    spacing: Duration,
    budget: Duration,
}

impl Default for Pacer {
    fn default() -> Self {
        Self::new(CARD_SPACING, CARD_BUDGET)
    }
}

impl Pacer {
    /// A pacer starting requests `spacing` apart, each given `budget`.
    #[must_use]
    pub fn new(spacing: Duration, budget: Duration) -> Self {
        Self {
            turn: tokio::sync::Mutex::new(None),
            spacing,
            budget,
        }
    }

    /// `request`, sent in its turn and cut at the budget, when it
    /// answers `cut()`.
    async fn paced<T, E>(
        &self,
        request: impl Future<Output = Result<T, E>>,
        cut: impl FnOnce() -> E,
    ) -> Result<T, E> {
        // Held through the request: the next waits for this one to
        // end, and for its spacing, in the order they asked.
        let mut last = self.turn.lock().await;
        if let Some(started) = *last {
            tokio::time::sleep_until(started + self.spacing).await;
        }
        *last = Some(Instant::now());
        tokio::time::timeout(self.budget, request)
            .await
            .unwrap_or_else(|_| Err(cut()))
    }

    /// `request` given the moment it is to be cut, sent in its turn and
    /// cut at the earlier of the caller's deadline `by` and the budget.
    /// A turn that would come at or after `by`, or a wait for it that
    /// outlasts `by`, is `held()`: the request reached no site, and it
    /// takes no turn from the requests behind it.
    async fn paced_by<T, E, F>(
        &self,
        by: Instant,
        request: impl FnOnce(Instant) -> F,
        held: impl FnOnce() -> E,
    ) -> Result<T, E>
    where
        F: Future<Output = Result<T, E>>,
    {
        let Ok(mut last) = tokio::time::timeout_at(by, self.turn.lock()).await else {
            return Err(held());
        };
        let turn = last.map_or_else(Instant::now, |started| {
            (started + self.spacing).max(Instant::now())
        });
        if turn >= by {
            return Err(held());
        }
        tokio::time::sleep_until(turn).await;
        let now = Instant::now();
        // A wake that oversleeps past the deadline leaves no time.
        if now >= by {
            return Err(held());
        }
        *last = Some(now);
        request(by.min(now + self.budget)).await
    }
}

/// A site's pages, asked at its pacer's pace.
pub struct Paced {
    inner: Arc<dyn Pages>,
    pacer: Arc<Pacer>,
}

impl Paced {
    /// `inner`'s pages, each request in its turn at `pacer`.
    #[must_use]
    pub fn new(inner: Arc<dyn Pages>, pacer: Arc<Pacer>) -> Self {
        Self { inner, pacer }
    }
}

#[async_trait::async_trait]
impl Pages for Paced {
    async fn has(&self, entry: u32, episode: u32, audio: Audio) -> Result<bool, AniError> {
        self.pacer
            .paced(self.inner.has(entry, episode, audio), || AniError::Timeout)
            .await
    }

    async fn resolve(
        &self,
        entry: u32,
        episode: u32,
        audio: Audio,
        quality: &str,
    ) -> Result<Option<ResolvedStream>, Staged> {
        self.pacer
            .paced(self.inner.resolve(entry, episode, audio, quality), || {
                Staged {
                    stage: Stage::Page,
                    error: AniError::Timeout,
                }
            })
            .await
    }

    async fn has_by(
        &self,
        entry: u32,
        episode: u32,
        audio: Audio,
        by: Instant,
    ) -> Result<bool, AniError> {
        self.pacer
            .paced_by(
                by,
                |cut| self.inner.has_by(entry, episode, audio, cut),
                || AniError::GateRefused,
            )
            .await
    }

    async fn resolve_by(
        &self,
        entry: u32,
        episode: u32,
        audio: Audio,
        quality: &str,
        by: Instant,
    ) -> Result<Option<ResolvedStream>, Staged> {
        self.pacer
            .paced_by(
                by,
                |cut| self.inner.resolve_by(entry, episode, audio, quality, cut),
                || Staged {
                    stage: Stage::Page,
                    error: AniError::GateRefused,
                },
            )
            .await
    }

    /// Read from the stream's own host, not the site's pages, so it
    /// waits for no turn.
    async fn length(&self, stream: &ResolvedStream) -> Option<f64> {
        self.inner.length(stream).await
    }
}

#[cfg(test)]
#[path = "pacer_test.rs"]
mod tests;
