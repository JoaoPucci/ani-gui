//! The listing source's own steps: building it, what its memory
//! answers before its site, and recording its health.

use std::sync::Arc;

use super::{ListingSource, Memory};
use crate::app::AppState;
use crate::scraper::provider::ProviderId;
use crate::sources::health::{Failure, Outcome};
use crate::sources::{
    Audio, Cx, Descriptor, EpisodeAsk, KeptPlayable, Served, ShowQuery, SiteAccess, SourceError,
};

/// What share of an open ask's budget what a source remembers may take
/// before its site is asked: a third, which leaves the site two thirds,
/// longer than the window it has to give a first answer.
const MEMORY_SHARE: u32 = 3;

/// `ask` with its budget less `spent`, what the memory took before the
/// site is asked: the site's answer, its first answer included, is due
/// within what is left, so the whole ask ends within its budget and a
/// cut past it is the site's.
#[must_use]
pub(super) fn left_after(ask: &EpisodeAsk, spent: std::time::Duration) -> EpisodeAsk {
    let total = ask.budget.total.saturating_sub(spent);
    EpisodeAsk {
        budget: crate::sources::Budget {
            first_answer: ask.budget.first_answer.map(|first| first.min(total)),
            total,
        },
        ..ask.clone()
    }
}

/// The least the memory must take of the budget for the site's running
/// out of the rest to be laid at the memory's door: a second. Less
/// leaves the site next to its whole budget.
const MATERIAL: std::time::Duration = std::time::Duration::from_secs(1);

/// Whether the memory's `spent` cost the site its answer: it took a
/// material share of the budget, and the site's walk, `walked` long,
/// then ran out the `left` it had, rather than failing by itself
/// before (one request timing out, say).
#[must_use]
pub(super) fn memory_cost_the_site(
    spent: std::time::Duration,
    walked: std::time::Duration,
    left: std::time::Duration,
) -> bool {
    spent >= MATERIAL && walked >= left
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
        if self.memory_first(show, ask) {
            // Its share of the budget at most, so the site asked after
            // it still answers within the rest ([`left_after`]).
            // The memory is told the share as its budget, so it windows
            // its own addresses within it.
            let share = ask.budget.total / MEMORY_SHARE;
            let within = EpisodeAsk {
                budget: crate::sources::Budget {
                    first_answer: None,
                    total: share,
                },
                ..ask.clone()
            };
            let remembered = tokio::time::timeout(share, self.remembered(show, &within)).await;
            return remembered.ok().flatten().map(Ok);
        }
        None
    }

    /// Whether the source's memory is asked for `ask` of `show` before
    /// its site, when the site may be asked ([`Memory::first`]).
    pub(super) fn memory_first(&self, show: &ShowQuery, ask: &EpisodeAsk) -> bool {
        self.memory
            .as_ref()
            .is_some_and(|memory| memory.first(show, ask))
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
