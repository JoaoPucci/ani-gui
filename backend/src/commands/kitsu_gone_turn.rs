//! One Kitsu id's verdicts at a time.
//!
//! A detail read publishes what Kitsu answered — the row cached and the
//! gone mark taken, or the mark written and the row deleted — as one
//! step against every other verdict on the same id ([`super`]). That
//! step was the history's guard, one lock for every id, held across the
//! database writes, and every detail read takes the guard first: each
//! Continue card's read queued behind whichever show's row was being
//! written, which on a slow disk is seconds. The id's turn orders only
//! the verdicts on that id. The guard is still asked for the moments it
//! keeps — Kitsu serving the id, answering it gone, the history
//! removing it — and a served verdict lets it go before its cache read
//! or write. A gone verdict, rarer, still writes under it
//! ([`super::note_failure`]).
//!
//! Turns belong to one history, as the guard's moments do: the key
//! carries the history's file.

use std::collections::BTreeSet;
use std::path::Path;
use std::sync::{Condvar, Mutex, PoisonError};

/// The ids whose turn is taken, each under its history's file.
static TAKEN: Mutex<BTreeSet<String>> = Mutex::new(BTreeSet::new());

/// Signalled whenever a turn is given back.
static GIVEN_BACK: Condvar = Condvar::new();

/// The turn of one id of one history, given back when dropped.
pub(crate) struct Turn(String);

/// Take `id`'s turn on the history at `history`, waiting while another
/// verdict on it has the turn. The wait leaves the async runtime free
/// ([`crate::history::guard::waiting`]), as a wait on the guard does.
pub(crate) fn take(history: &Path, id: &str) -> Turn {
    let key = format!("{}\u{0}{id}", history.display());
    crate::history::guard::waiting(|| {
        let mut taken = TAKEN.lock().unwrap_or_else(PoisonError::into_inner);
        while taken.contains(&key) {
            taken = GIVEN_BACK
                .wait(taken)
                .unwrap_or_else(PoisonError::into_inner);
        }
        taken.insert(key.clone());
    });
    Turn(key)
}

impl Drop for Turn {
    fn drop(&mut self) {
        TAKEN
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .remove(&self.0);
        GIVEN_BACK.notify_all();
    }
}
