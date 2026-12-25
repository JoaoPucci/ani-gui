//! Work a page's read was answered ahead of: the read carries a
//! ticket for it, as it does for a fill the gate held back
//! ([`super`]), and the page learns from the same wait
//! ([`super::wait_any`]) when the work has landed.
//!
//! A held-back fill is retried here, by this module's own schedule.
//! This work is not: whoever holds it first runs it, and ends the
//! ticket by dropping what [`hold`] handed over. Nothing here waits,
//! retries or times anything.

use std::time::Instant;

use super::registry::Registry;
use super::{note, registry, ENDED};
use crate::app::AppState;

/// Work held under a ticket.
#[derive(Debug)]
pub(crate) struct Held {
    /// The ticket the page waits on.
    pub(crate) ticket: u64,
    /// Present for the first to hold the work, whose it is to run:
    /// dropping it ends the ticket. `None` when the work was already
    /// running and this read joined it.
    pub(crate) started: Option<Running>,
}

/// Work that is running. Ends its ticket when dropped: landed when
/// [`Running::landed`] said so, unlanded otherwise, so work that
/// panics or is cancelled never leaves its name taken.
#[derive(Debug)]
pub(crate) struct Running {
    key: String,
    ticket: u64,
    landed: bool,
}

impl Running {
    /// The work is done and what it brought is kept: a page that
    /// reads again is served it.
    pub(crate) fn landed(mut self) {
        self.landed = true;
    }
}

impl Drop for Running {
    fn drop(&mut self) {
        registry().end(&self.key, self.ticket, self.landed);
        ENDED.send_modify(|n| *n += 1);
        tracing::debug!(
            ticket = self.ticket,
            landed = self.landed,
            "held work ended"
        );
    }
}

/// Hold the work named `name` in this app under a ticket, noting the
/// ticket on the read being served ([`super::collect`]). `None` when
/// as many tickets are out as the registry holds
/// ([`super::registry::MAX_PENDING`]): the work may still be run, and
/// no page is told of it.
pub(crate) fn hold(state: &AppState, name: &str) -> Option<Held> {
    #[cfg(test)]
    if NONE_TO_BE_HAD.with(std::cell::Cell::get) {
        return None;
    }
    let key = key_of(state, name);
    let (ticket, fresh) = registry().hold(&key, Instant::now())?;
    note(ticket);
    Some(Held {
        ticket,
        // Built only for the first holder: a `Running` ends the
        // ticket when dropped, one made for a joiner included.
        started: fresh.then(|| Running {
            key,
            ticket,
            landed: false,
        }),
    })
}

/// The registry's key of the work named `name` in the app `state`.
fn key_of(state: &AppState, name: &str) -> String {
    format!("work\u{0}{:p}\u{0}{name}", std::ptr::from_ref(state))
}

/// The ticket of the work named `name` in this app while it runs,
/// noted on the read being served as [`hold`] notes it; `None` when it
/// is not running. Joins and never starts it.
pub(crate) fn joined(state: &AppState, name: &str) -> Option<u64> {
    let ticket = join(&mut registry(), &key_of(state, name), Instant::now())?;
    note(ticket);
    Some(ticket)
}

/// The ticket `key` waits on in `registry` while it does, served again
/// as [`Registry::hold`] serves a key already waiting; `None` when it
/// is not waiting, and nothing is held for it.
fn join(registry: &mut Registry, key: &str, now: Instant) -> Option<u64> {
    let ticket = registry.pending(key)?;
    registry.served(ticket, now);
    Some(ticket)
}

#[cfg(test)]
thread_local! {
    /// Set while a test on this thread wants [`hold`] to answer as it
    /// does with the registry full. The registry is one for the whole
    /// process, so a test that filled it for real would leave none
    /// for the tests running beside it.
    static NONE_TO_BE_HAD: std::cell::Cell<bool> = const { std::cell::Cell::new(false) };
}

/// Until what this returns is dropped, [`hold`] hands this thread no
/// ticket, as with the registry full.
#[cfg(test)]
pub(crate) fn none_to_be_had() -> impl Drop {
    struct Lifted;
    impl Drop for Lifted {
        fn drop(&mut self) {
            NONE_TO_BE_HAD.with(|full| full.set(false));
        }
    }
    NONE_TO_BE_HAD.with(|full| full.set(true));
    Lifted
}

#[cfg(test)]
#[path = "held_fill_work_test.rs"]
mod tests;
