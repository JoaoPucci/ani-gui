//! A gate-admitting [`Fetch`] decorator: every provider request
//! — search, detail page, episodes, languages, embed, master — passes
//! through [`ScraperGate::admit`] before the transport runs. The
//! resolve walk's own pre-flight admit paces one slot per alias; this
//! wrapper is what holds the per-REQUEST spacing contract when a
//! background resolve fans out into candidate probes and the episode
//! chain.

use crate::error::Result;
use crate::scraper::gate::{ScrapePriority, ScraperGate};

use super::fetch::{Fetch, FetchRequest, FetchResponse};

/// See the module docs. Interactive admits are a no-op by the gate's
/// own contract, so click-path latency is untouched; background
/// requests each take a paced slot and are refused while the breaker
/// is open.
pub struct GatedFetch<'g, F> {
    inner: F,
    gate: Option<&'g ScraperGate>,
    priority: ScrapePriority,
    /// The half-open trial sanction, when this chain's first admit
    /// took the trial. One GatedFetch is one logical resolve chain,
    /// so carrying the sanction here lets the chain's remaining
    /// fetches ride the trial instead of being refused by it.
    sanction: std::sync::Mutex<Option<tokio::time::Instant>>,
    /// When the chain's latest attempt started, taken after
    /// admission. The breaker's stale filters compare an outcome's
    /// timestamp against the last recovery, so evidence stamped with
    /// the chain's START is discarded whenever a concurrent resolve
    /// recorded recovery mid-chain; the latest attempt is the fetch
    /// that actually observed the outcome. Post-admission, so paced
    /// queueing never backdates it.
    last_attempt_at: std::sync::Mutex<Option<tokio::time::Instant>>,
    /// Whether the chain's latest request is still waiting on the
    /// gate: set as a request is asked for, cleared as the gate
    /// answers for it, admitting or refusing. Never reset by a
    /// cancellation — a request cut off mid-wait never left the gate,
    /// and the walk that cut it reads this afterwards to tell that
    /// from a host not answering an admitted request
    /// ([`Fetch::awaiting_admission`]).
    latest_queued: std::sync::atomic::AtomicBool,
}

impl<'g, F> GatedFetch<'g, F> {
    /// Wrap `inner` so every request admits through `gate` at
    /// `priority`. A `None` gate is a plain passthrough (tests, and
    /// callers that pace elsewhere).
    pub fn new(inner: F, gate: Option<&'g ScraperGate>, priority: ScrapePriority) -> Self {
        Self {
            inner,
            gate,
            priority,
            sanction: std::sync::Mutex::new(None),
            last_attempt_at: std::sync::Mutex::new(None),
            latest_queued: std::sync::atomic::AtomicBool::new(false),
        }
    }

    /// The post-admission start of the chain's latest attempt —
    /// what a breaker outcome produced by this chain should be
    /// timestamped with. `None` before the first attempt.
    pub fn last_attempt_at(&self) -> Option<tokio::time::Instant> {
        *self.last_attempt_at.lock().expect("attempt stamp lock")
    }
}

#[async_trait::async_trait]
impl<F: Fetch> Fetch for GatedFetch<'_, F> {
    fn last_attempt_at(&self) -> Option<tokio::time::Instant> {
        GatedFetch::last_attempt_at(self)
    }

    fn awaiting_admission(&self) -> bool {
        self.latest_queued.load(std::sync::atomic::Ordering::SeqCst)
    }

    /// The inner transport's reading of the latest request it made. A
    /// request the gate refused is not one of them: the reading stays
    /// the one before it, and the walks stop on the refusal without
    /// reading it.
    fn last_attempt_unreached(&self) -> bool {
        self.inner.last_attempt_unreached()
    }

    async fn fetch(&self, req: &FetchRequest) -> Result<FetchResponse> {
        if let Some(gate) = self.gate {
            // A refusal only happens for background priority while
            // the breaker is open. It keeps its identity: mapped to
            // Network it would be recorded as an upstream failure,
            // and every background warmup would refresh the open
            // breaker's cooldown without contacting the provider.
            let held = *self.sanction.lock().expect("sanction lock");
            self.latest_queued
                .store(true, std::sync::atomic::Ordering::SeqCst);
            let answered = gate.admit_chained(self.priority, held).await;
            self.latest_queued
                .store(false, std::sync::atomic::Ordering::SeqCst);
            let granted = answered.map_err(|_| crate::error::AniError::GateRefused)?;
            *self.sanction.lock().expect("sanction lock") = granted;
        }
        *self.last_attempt_at.lock().expect("attempt stamp lock") =
            Some(tokio::time::Instant::now());
        let response = self.inner.fetch(req).await;
        // Any response at all is the provider heard, whatever its
        // status says of the request.
        if let (Some(gate), Ok(_)) = (self.gate, &response) {
            gate.note_heard(tokio::time::Instant::now());
        }
        response
    }
}

#[cfg(test)]
#[path = "gated_test.rs"]
mod tests;
