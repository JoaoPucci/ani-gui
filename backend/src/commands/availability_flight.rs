//! One walk per availability row.
//!
//! A lookup that reaches the provider walks it — searches, alias
//! recovery, the episode listing — and against the scraper gate's
//! background pacing that walk can take most of a minute. Nothing
//! used to stop the same row being walked several times at once: every
//! Home mount warmed its rails afresh and re-asked its Continue
//! Watching rows, so a show still being walked from the last mount was
//! walked again beside it, each walk taking its share of the same
//! background admissions and slowing all of them toward the deadline.
//!
//! So a walk is a flight, kept per cache row — `(kitsu_id, mode)`, the
//! key [`cache_key`](crate::commands::availability::cache_key) names — and a lookup of a row whose walk is out
//! waits on that walk instead of starting another. The walk runs in a
//! task of its own, not inside any one caller, so who leaves when is a
//! question of bookkeeping rather than of whose future is dropped:
//!
//! - **Not shared.** A lookup with no Kitsu id has no row to share,
//!   and a cache-skipping refresh asks the provider itself: a walk
//!   already out may have set off before the question the refresh
//!   exists to answer was asked. Both walk inline, as before.
//! - **Joining.** A background caller joins whatever walk is out. An
//!   interactive caller joins an interactive walk only: a background
//!   walk waits its paced turn at the gate for every request, and the
//!   user waiting on the answer would wait with it.
//! - **Displacing.** An interactive caller finding a background walk
//!   out starts an interactive one in its place. The background walk
//!   ends where it is, and its callers move onto the interactive walk
//!   rather than losing their answer. Being interactive, that walk
//!   ends when its last caller leaves, like any other.
//! - **Older than the row.** A walk that set off before a
//!   cache-skipping refresh wrote the row is joined by nobody: a
//!   lookup asked after the refresh starts a walk of its own in its
//!   place, as above, so it is never handed an answer older than the
//!   row it would have read. The older walk's own write is already
//!   refused by the row's write ordering (`availability_refresh`).
//!   The walk it starts is interactive when the caller is, or when the
//!   older walk was interactive and had callers: those move onto it,
//!   and would displace a background walk a second time.
//! - **The first caller leaves while others wait.** The walk goes on;
//!   whoever is still waiting gets its verdict.
//! - **The last caller leaves an interactive walk.** It ends: nobody
//!   is waiting on it, and it is not paced.
//! - **The last caller leaves a background walk.** It walks on — a
//!   Continue Watching probe abandoned with its page is the same walk
//!   the next mount asks for, and its verdict is cached for whoever
//!   asks next — up to [`UNWATCHED_MAX`] such walks; past that, it
//!   ends. A caller arriving while it is out joins it.
//! - **The walk finishes.** It leaves the table before it publishes,
//!   so a caller arriving afterwards starts a walk of its own — which
//!   finds the verdict cached, or walks again where there was none.
//! - **The walk panics.** Release builds abort the process on a panic,
//!   so this is for debug builds and tests: the entry is removed as the
//!   task unwinds, so nothing is left behind, and its callers panic in
//!   turn, as a lookup whose walk panicked always did.
//!
//! - **Who claims what it came to.** One walk is one set of requests,
//!   however many callers wait on it. A caller that records what the
//!   requests came to asks through [`check_shared_claiming`], and is
//!   handed the walk's one claim: the first such caller with
//!   something to record takes it, so the outcome is counted at most
//!   once. Another caller with something to record that comes while
//!   that record is being made waits for it, so a caller that reads
//!   the source's health once its call returns reads the outcome
//!   counted, whichever caller counted it. A lookup walking alone has
//!   its walk's claim to itself, and a caller of [`check_shared`] is
//!   handed none.
//!
//! The walk is the first caller's: its arguments, and the AniList
//! class it was asked in — except that a walk started for interactive
//! callers (see **Older than the row**) runs at interactive priority,
//! at the scraper gate and at AniList alike. A caller joining it takes
//! the verdict the first caller's arguments reached. Every surface
//! that asks sends the same arguments for a show — its titles, count,
//! year and subtype, from the same Kitsu entry — and the verdict is
//! written to the one row whoever asked.

use std::collections::HashMap;
#[cfg(test)]
use std::sync::atomic::Ordering;
use std::sync::{Arc, Mutex, PoisonError};

use tokio::sync::watch;
use tokio::task::AbortHandle;

use super::availability::{check_availability, AvailabilityArgs, AvailabilityResponse};
use crate::app::AppState;
use crate::error::Result;

/// How many background walks may run on with nobody waiting. Three is
/// the renderer's share of background probes at once, so a page left
/// with all of them out keeps all of them.
pub(crate) const UNWATCHED_MAX: usize = 3;

/// What a walk's callers hear.
#[derive(Clone)]
enum Slot {
    Walking,
    Answered(Result<AvailabilityResponse>, Claim),
    /// An interactive walk took this one's place: ask again.
    Superseded,
}

struct Flight {
    id: u64,
    interactive: bool,
    /// The row's refresh generation when the walk set off.
    generation: u64,
    slot: watch::Sender<Slot>,
    walk: AbortHandle,
    waiters: usize,
}

#[derive(Default)]
struct Table {
    flights: HashMap<String, Flight>,
    next_id: u64,
    /// Live background walks nobody is waiting on.
    unwatched: usize,
    /// The AniList class each walk runs in, by walk, as the walk
    /// itself reads it at its first poll: a walk aborted before then
    /// has none.
    #[cfg(test)]
    classes: HashMap<u64, crate::meta::anilist_gate::Class>,
}

/// The walks in flight, per row. One per app state; a clone shares
/// the table.
#[derive(Clone, Default)]
pub struct AvailabilityFlights {
    table: Arc<Mutex<Table>>,
}

/// Answer `args`, sharing the walk of its row with every other lookup
/// of that row out at the same time (see the module docs).
///
/// # Errors
/// What [`check_availability`] returns.
///
/// # Panics
/// When the walk this lookup waited on panicked.
pub async fn check_shared(
    state: &Arc<AppState>,
    args: AvailabilityArgs,
) -> Result<AvailabilityResponse> {
    state
        .availability_refreshes
        .flights
        .check(state, args)
        .await
        .0
}

/// What a caller of [`check_shared_claiming`] hears of its row's walk.
pub struct Walked {
    /// What the walk came to.
    pub answer: Result<AvailabilityResponse>,
    /// The walk's one claim on what it came to, shared by every caller
    /// it answers.
    pub claim: Claim,
}

/// As [`check_shared`], with the walk's claim on what it came to. A
/// caller of [`check_shared`] is not handed it.
///
/// # Panics
/// When the walk this lookup waited on panicked.
pub async fn check_shared_claiming(state: &Arc<AppState>, args: AvailabilityArgs) -> Walked {
    let (answer, claim) = state
        .availability_refreshes
        .flights
        .check(state, args)
        .await;
    Walked { answer, claim }
}

/// What one walk came to, claimed once: shared by every caller the
/// walk answers, and taken by the first that records it. A caller that
/// finds it taken while that record is being made waits for it, so
/// whoever reads what the record wrote once its call returns reads it
/// written.
#[derive(Clone, Default)]
pub struct Claim(Arc<Claimed>);

#[derive(Default)]
struct Claimed {
    /// Whether it was taken, held for as long as the first caller's
    /// record is being made.
    taken: Mutex<bool>,
    /// Callers between asking for the lock and holding it, as a test
    /// reads them: one that waits for the first caller's record is
    /// counted for as long as it waits.
    #[cfg(test)]
    waiting: std::sync::atomic::AtomicUsize,
}

impl Claim {
    /// Whether this is the first take, as a test takes it.
    #[cfg(test)]
    #[must_use]
    pub fn take(&self) -> bool {
        self.record_once(|| {})
    }

    /// Record what the walk came to with `record`, for the first
    /// caller to get here, and for any other return once that record
    /// is made. `true` when `record` ran. The record is a write to the
    /// cache that awaits nothing, so the lock held across it is not
    /// held across an await.
    pub fn record_once(&self, record: impl FnOnce()) -> bool {
        let mut taken = self.lock();
        if *taken {
            return false;
        }
        record();
        *taken = true;
        true
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, bool> {
        #[cfg(test)]
        self.0.waiting.fetch_add(1, Ordering::AcqRel);
        let taken = self.0.taken.lock().unwrap_or_else(PoisonError::into_inner);
        #[cfg(test)]
        self.0.waiting.fetch_sub(1, Ordering::AcqRel);
        taken
    }

    /// How many callers are waiting for the first caller's record to
    /// be made.
    #[cfg(test)]
    #[must_use]
    pub fn waiting(&self) -> usize {
        self.0.waiting.load(Ordering::Acquire)
    }
}

impl AvailabilityFlights {
    fn table(&self) -> std::sync::MutexGuard<'_, Table> {
        self.table.lock().unwrap_or_else(PoisonError::into_inner)
    }

    async fn check(
        &self,
        state: &Arc<AppState>,
        args: AvailabilityArgs,
    ) -> (Result<AvailabilityResponse>, Claim) {
        let Some(key) = shared_row(&args) else {
            return (check_availability(state, &args).await, Claim::default());
        };
        loop {
            let (mut slot, _waiting) = self.join(state, &key, &args);
            let heard = slot
                .wait_for(|s| !matches!(s, Slot::Walking))
                .await
                .map(|s| s.clone());
            match heard {
                Ok(Slot::Answered(got, claim)) => return (got, claim),
                Ok(Slot::Superseded) => {}
                Ok(Slot::Walking) | Err(_) => {
                    panic!("the availability walk for {key} ended without an answer")
                }
            }
        }
    }

    /// Wait on the walk out for `key`, or start one.
    fn join(
        &self,
        state: &Arc<AppState>,
        key: &str,
        args: &AvailabilityArgs,
    ) -> (watch::Receiver<Slot>, Waiting) {
        let caller_interactive = !args.background;
        let generation = state.availability_refreshes.generation(key);
        let mut table = self.table();
        let mut displaced = None;
        if let Some(flight) = table.flights.get_mut(key) {
            if flight.generation == generation && joins(flight.interactive, caller_interactive) {
                let was_unwatched = flight.waiters == 0;
                flight.waiters += 1;
                let joined = (flight.slot.subscribe(), self.waiter(key, flight.id));
                if was_unwatched {
                    table.unwatched -= 1;
                }
                return joined;
            }
            let id = flight.id;
            displaced = table.take(key, id);
        }
        // Started for whoever will wait on it: the callers of a
        // displaced interactive walk move onto this one, and would
        // displace it again were it background.
        let interactive = starts_interactive(
            caller_interactive,
            displaced.as_ref().map(|d| (d.interactive, d.waiters)),
        );
        let mut args = args.clone();
        args.background = !interactive;
        table.next_id += 1;
        let id = table.next_id;
        let (slot, heard) = watch::channel(Slot::Walking);
        let class = walk_class(interactive, crate::meta::anilist_gate::current_class());
        let walk = tokio::spawn(crate::meta::anilist_gate::in_class(
            class,
            walk(Arc::clone(state), args, self.clone(), key.to_owned(), id),
        ))
        .abort_handle();
        table.flights.insert(
            key.to_owned(),
            Flight {
                id,
                interactive,
                generation,
                slot,
                walk,
                waiters: 1,
            },
        );
        drop(table);
        if let Some(old) = displaced {
            old.walk.abort();
            old.slot.send_replace(Slot::Superseded);
        }
        (heard, self.waiter(key, id))
    }

    fn waiter(&self, key: &str, id: u64) -> Waiting {
        Waiting {
            flights: self.clone(),
            key: key.to_owned(),
            id,
        }
    }

    /// A caller of `key`'s walk `id` stopped waiting.
    fn leave(&self, key: &str, id: u64) {
        let mut table = self.table();
        let unwatched = table.unwatched;
        let Some(flight) = table.flights.get_mut(key).filter(|f| f.id == id) else {
            return;
        };
        flight.waiters -= 1;
        if flight.waiters > 0 {
            return;
        }
        // Unwatched from here, whether it walks on or `take` ends it
        // and uncounts it again.
        table.unwatched += 1;
        if outlives_its_callers(flight_is_interactive(&table, key), unwatched) {
            return;
        }
        let ended = table.take(key, id);
        drop(table);
        if let Some(flight) = ended {
            flight.walk.abort();
        }
    }
}

fn flight_is_interactive(table: &Table, key: &str) -> bool {
    table.flights.get(key).is_some_and(|f| f.interactive)
}

/// One caller waiting on a walk; dropping it — the caller answered,
/// or gone — is that caller leaving.
struct Waiting {
    flights: AvailabilityFlights,
    key: String,
    id: u64,
}

impl Drop for Waiting {
    fn drop(&mut self) {
        self.flights.leave(&self.key, self.id);
    }
}

#[path = "availability_flight_rule.rs"]
mod rule;
pub(crate) use rule::{joins, outlives_its_callers, shared_row, starts_interactive, walk_class};

#[path = "availability_flight_walk.rs"]
mod walk;
use walk::walk;

#[cfg(test)]
#[path = "availability_flight_probe.rs"]
mod probe;

#[cfg(test)]
#[path = "availability_flight_claim_test.rs"]
mod claim_tests;
