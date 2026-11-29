//! How often each provider answers while the direct route is on: the
//! numbers the decision to drop hianime as the fallback waits on.
//!
//! Every walk that ends with an answer — a stream, or a probe's verdict
//! on a show it found, the mode there or not — is counted once, by
//! where it ended: the direct route answered (`direct`), hianime answered after
//! the direct route was asked (`fallback`), or hianime answered a show
//! the direct route could not be asked for — no MyAnimeList id, a
//! filing it could not explain, a placement whose reads failed or ran
//! out of time, or an episode the route does not take: past its count,
//! past the episode the hosts confirmed, or one its listing cannot name
//! (`unplaced`). A walk that ends in a miss (the show not found, its
//! pick refused, or its episode found with nothing to play), in a probe
//! that found the show and could not tell the mode, or with nobody
//! answering is not counted: it says nothing about which provider
//! serves. Neither is
//! one that listed the direct route and never asked it — it started
//! from the provider a positive row remembers, or skipped the route
//! while its gate refused. Nothing is
//! counted with the flag off. The counts are kept in the metadata cache
//! for a year from their last change and shown on the Diagnostics page.

use serde::{Deserialize, Serialize};

use crate::app::AppState;
use crate::cache::{meta_cache_get, meta_cache_put};
use crate::scraper::provider::ProviderId;

/// The counts, as kept and as the Diagnostics page reads them.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Counts {
    /// Walks the direct route answered.
    pub direct: u64,
    /// Walks hianime answered after the direct route was asked.
    pub fallback: u64,
    /// Walks hianime answered for a show the direct route could not be
    /// asked for.
    pub unplaced: u64,
}

/// Which count a walk adds to.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Ended {
    /// The direct route answered.
    Direct,
    /// Another provider answered after the direct route was asked.
    Fallback,
    /// Another provider answered; the direct route was not asked.
    Unplaced,
}

/// Where a walk that `answered` ended, given whether the direct route
/// was in its order (`listed`) and was asked in it (`asked`). `None`
/// for a walk that ended in a miss or that nobody answered (`answered`
/// is `None`), and for one that listed the direct
/// route without asking it — started from a provider a positive row
/// remembers, or skipped it while it refused — which says nothing
/// about what it serves.
#[must_use]
pub fn ended(listed: bool, asked: bool, answered: Option<ProviderId>) -> Option<Ended> {
    match answered? {
        ProviderId::Megaplay => Some(Ended::Direct),
        _ if asked => Some(Ended::Fallback),
        _ if listed => None,
        _ => Some(Ended::Unplaced),
    }
}

impl Counts {
    /// The counts with one more walk that ended `how`.
    #[must_use]
    pub fn with(mut self, how: Ended) -> Self {
        let n = match how {
            Ended::Direct => &mut self.direct,
            Ended::Fallback => &mut self.fallback,
            Ended::Unplaced => &mut self.unplaced,
        };
        *n = n.saturating_add(1);
        self
    }
}

/// How long the counts are kept past their last change.
const KEPT_FOR: std::time::Duration = std::time::Duration::from_secs(365 * 24 * 60 * 60);

/// The counts kept, or none counted yet.
#[must_use]
pub fn read(state: &AppState) -> Counts {
    meta_cache_get(&state.cache_pool, crate::cache::families::DIRECT_COUNTS)
        .ok()
        .flatten()
        .and_then(|body| serde_json::from_str(&body).ok())
        .unwrap_or_default()
}

/// Count one walk that ended `how`. Walks end concurrently, so the
/// read and the write are one step under a lock; a write that fails is
/// a count lost, never a walk failed.
pub fn record(state: &AppState, how: Ended) {
    static LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());
    let _held = LOCK
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    let counts = read(state).with(how);
    if let Ok(body) = serde_json::to_string(&counts) {
        let _ = meta_cache_put(
            &state.cache_pool,
            crate::cache::families::DIRECT_COUNTS,
            &body,
            KEPT_FOR.as_secs(),
        );
    }
}
