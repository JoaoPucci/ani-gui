//! One budget for every request this app sends AniList.
//!
//! AniList limits the API per client — at present 30 requests a
//! minute while it runs degraded, 90 otherwise — and answers a client
//! past it with a 429 and a one-minute timeout, during which further
//! requests are refused too. Nothing in
//! the app owns that budget on its own: trending, banners, episode
//! thumbnails, airing, the id bridges and the signed-in account's
//! reads and writes all spend it, and a cold home page asks for
//! several of them per card at once. So every GraphQL transport — the
//! public POST, the `streamingEpisodes` lookup and the authenticated
//! account POST — sends through the gate kept here for AniList's API
//! host, and the gate does two things:
//!
//! - **Paces.** No more than [`Pace::capacity`] requests leave in any
//!   [`Pace::window`], [`Pace::min_gap`] apart, so a burst queues
//!   under the limit instead of tripping it. Background fills —
//!   thumbnails, banners, airing seeds — may use all but
//!   [`Pace::reserve`] of the window, which is held for what the user
//!   is looking at.
//! - **Cools down.** A 429 (or a 503 that says when to come back)
//!   records "not before T", T being now plus the advertised wait or
//!   [`Pace::default_cool_down`] when none came; so does a response
//!   saying no requests remain in the window. Until T nothing is sent.
//!
//! A caller waits for its turn only within its class's budget
//! ([`Pace::interactive_wait`], [`Pace::background_wait`], a whole
//! [`Pace::window`] for a spare request); past it,
//! it gets [`AniError::RateLimited`] with the wait left, and no
//! request is spent. A 429 that arrives anyway is retried once when
//! its window ends inside the budget, and is otherwise returned as
//! the rate limit it is.
//!
//! Whether AniList counts the public and the authenticated requests
//! in one budget is not documented; its limit is stated per client,
//! and the 429s observed while signed in arrived for both alike. They
//! share one gate: if the budgets are separate, sharing costs some
//! headroom; if they are one, keeping two would spend it twice.
//!
//! The gate is chosen by the request's host. AniList's API host has
//! one for the life of the process. Any other host — in practice only
//! a test's mock server — gets a fresh gate per call unless a test
//! shares one
//! ([`share_for_tests`]), so tests that never asked for pacing do not
//! pace each other through a reused mock port.

use std::collections::HashMap;
use std::future::Future;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, LazyLock, Mutex};
use tokio::time::Instant;

use crate::error::{AniError, Result};

#[path = "anilist_gate_answer.rs"]
mod answer;
#[path = "anilist_gate_pace.rs"]
mod pace;
use answer::{authority, not_sent, stay_away};
pub(crate) use pace::{Class, Ledger, Pace, ANILIST};
#[path = "anilist_gate_place.rs"]
mod place;
pub(crate) use place::{handing, place, retry_place, turn_in, wait_for, Place, RetryPlace};
#[path = "anilist_gate_purpose.rs"]
mod purpose;
pub(crate) use purpose::{Ask, Purpose};
#[path = "anilist_gate_turn.rs"]
mod turn;
pub(crate) use turn::{as_retry, as_spare, current_class, in_background, in_class, stands_back};
use turn::{sent, Waiting};

struct Gate {
    pace: Pace,
    ledger: Mutex<Ledger>,
    /// Requests other than retries and spare ones waiting for their turn
    /// now, and lanes holding lookups for one ([`Place`]). While any
    /// waits, no retry or spare request takes a turn.
    fresh_waiting: AtomicUsize,
    /// Held-back fills waiting for a retry's turn now ([`RetryPlace`]).
    retries_waiting: AtomicUsize,
    /// The class of each request let go, in the order it was let go:
    /// what a test reads the order of sending from, which a mock
    /// server's record of what it received does not keep.
    #[cfg(test)]
    let_go: Mutex<Vec<Class>>,
}

impl Gate {
    fn new(pace: Pace) -> Self {
        Self {
            pace,
            ledger: Mutex::new(Ledger::default()),
            fresh_waiting: AtomicUsize::new(0),
            retries_waiting: AtomicUsize::new(0),
            #[cfg(test)]
            let_go: Mutex::new(Vec::new()),
        }
    }

    /// The earliest a `class` request may leave: the ledger's answer;
    /// for a retry or a spare request no sooner than a moment from now
    /// while a request of another class waits; and for a spare request,
    /// while a held-back fill waits for its retry, only while the window
    /// leaves that retry room after it.
    fn ready_at(&self, ledger: &Ledger, class: Class, now: Instant) -> Instant {
        let at = turn::ready_at(&self.pace, ledger, &self.fresh_waiting, class, now);
        if class != Class::Spare || self.retries_waiting.load(Ordering::SeqCst) == 0 {
            return at;
        }
        match self.pace.retry_capacity().checked_sub(1) {
            Some(room) if room > 0 => at.max(ledger.ready_at_within(&self.pace, room, now)),
            // A retry allowed one request a window: none is left beside it.
            _ => at.max(now + self.pace.min_gap.max(turn::RETRY_YIELD)),
        }
    }

    fn ledger(&self) -> std::sync::MutexGuard<'_, Ledger> {
        self.ledger
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    /// Wait for `class`'s turn and take it, or refuse when the turn
    /// comes after `deadline`; a turn taken logs its line, labelled
    /// `ask`. Nothing is recorded until the turn is
    /// taken, so a caller dropped while it waits costs nothing.
    /// Returns the instant the turn was taken, for [`Ledger::settle`].
    async fn admit(&self, ask: Ask, class: Class, deadline: Instant) -> Result<Instant> {
        let mut waiting = None;
        let mut behind_retry = false;
        let began = Instant::now();
        loop {
            let (now, at, retries) = {
                let mut ledger = self.ledger();
                // Read under the lock: a send settled by another task
                // between a clock read and the lock would land after
                // `now`, and this send would go in behind it.
                let now = Instant::now();
                let at = self.ready_at(&ledger, class, now);
                if at <= now {
                    ledger.record_send(&self.pace, now);
                    if class == Class::Retry {
                        ledger.record_retry(&self.pace, now);
                    }
                    place::turn_taken();
                    #[cfg(test)]
                    self.let_go
                        .lock()
                        .unwrap_or_else(std::sync::PoisonError::into_inner)
                        .push(class);
                    let waited = now - began;
                    sent(&self.pace, ask, class, &ledger, now, waited, behind_retry);
                    return Ok(now);
                }
                // Against the ledger's own turn, not `at`: a spare request
                // standing back for another is not behind a retry.
                if class != Class::Retry
                    && ledger.ready_at_without_retries(&self.pace, class, now)
                        < ledger.ready_at(&self.pace, class, now)
                {
                    behind_retry = true;
                }
                (now, at, ledger.retries_in_window(&self.pace, now))
            };
            if at > deadline {
                return Err(not_sent(at - now, class, retries, behind_retry));
            }
            // A request of another class counts as waiting from here,
            // so no retry or spare request takes a turn ahead of it.
            if !stands_back(class) && waiting.is_none() {
                waiting = Some(Waiting::new(&self.fresh_waiting));
            }
            tokio::time::sleep_until(at).await;
        }
    }
}

static SHARED: LazyLock<Mutex<HashMap<String, Arc<Gate>>>> = LazyLock::new(|| {
    let mut gates = HashMap::new();
    gates.insert(
        authority(crate::meta::anilist::ANILIST_API),
        Arc::new(Gate::new(ANILIST)),
    );
    Mutex::new(gates)
});

fn shared() -> std::sync::MutexGuard<'static, HashMap<String, Arc<Gate>>> {
    SHARED
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
}

fn gate_for(url: &str) -> Arc<Gate> {
    shared()
        .get(&authority(url))
        .cloned()
        .unwrap_or_else(|| Arc::new(Gate::new(ANILIST)))
}

/// Send one AniList request through its host's gate, labelled `ask` in
/// its sent line. `send` builds and sends it; it is called once, or
/// twice when a refusal's window ends inside the caller's budget. The
/// response is returned as it came — a 429 included — for the
/// transport's own status mapping.
///
/// # Errors
/// [`AniError::RateLimited`] when the caller's turn would come past its
/// budget (nothing was sent); [`AniError::Network`] when sending
/// failed.
pub(crate) async fn send<F, Fut>(url: &str, ask: Ask, send: F) -> Result<reqwest::Response>
where
    F: Fn() -> Fut,
    Fut: Future<Output = reqwest::Result<reqwest::Response>>,
{
    let gate = gate_for(url);
    let class = current_class();
    // A lane's batch keeps the deadline its lookups' wait set in the
    // lane: its wait for a turn is the one they would have spent here.
    let own = Instant::now() + gate.pace.wait_for(class);
    let deadline = place::handed_deadline().map_or(own, |handed| handed.min(own));
    let mut retried = false;
    loop {
        let sent = gate.admit(ask, class, deadline).await?;
        let resp = send().await;
        gate.ledger().settle(sent, Instant::now());
        let resp = resp.map_err(|_| AniError::Network)?;
        let Some(wait) = stay_away(&resp, &gate.pace) else {
            return Ok(resp);
        };
        let until = Instant::now() + wait;
        gate.ledger().cool_down(until);
        let refused = !resp.status().is_success();
        if !refused || retried || until > deadline {
            return Ok(resp);
        }
        tracing::warn!(
            provider = "anilist",
            status = resp.status().as_u16(),
            ?wait,
            "tracker refused; one retry once its window ends"
        );
        retried = true;
    }
}

/// How long until a background fill could leave through `url`'s gate:
/// zero when one could leave now. Past zero, the gate is in a pause —
/// a cool-down, or a background share spent for the window.
pub(crate) fn background_wait(url: &str) -> std::time::Duration {
    let gate = gate_for(url);
    let now = Instant::now();
    let at = gate.ledger().ready_at(&gate.pace, Class::Background, now);
    at.saturating_duration_since(now)
}

/// How long until a retry of a held-back fill may start through
/// `url`'s gate: zero once the window holds fewer requests than
/// [`Pace::retry_capacity`], no request of another class waits, and
/// nothing else keeps it back.
pub(crate) fn retry_wait(url: &str) -> std::time::Duration {
    let gate = gate_for(url);
    let now = Instant::now();
    let ledger = gate.ledger();
    let at = gate.ready_at(&ledger, Class::Retry, now);
    at.saturating_duration_since(now)
}

#[cfg(test)]
#[path = "anilist_gate_shared.rs"]
mod shared_for_tests;
#[cfg(test)]
pub(crate) use shared_for_tests::share_for_tests;

#[cfg(test)]
#[path = "anilist_gate_test.rs"]
mod tests;

#[cfg(test)]
#[path = "anilist_gate_sent_test.rs"]
pub(crate) mod sent_tests;

#[cfg(test)]
#[path = "anilist_gate_spare_test.rs"]
mod spare_tests;
