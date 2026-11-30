//! A show's extras — the recaps and OADs hianime lists beside its
//! episodes ("12.5") — and a provider whose listing names none.
//!
//! The direct route lists a show in whole episodes from Kitsu's count,
//! so its answer says nothing of the show's extras. A row it answers
//! keeps the extras the row before it held and marks them unread when
//! no hianime listing named them ([`kept_for`]); it never records that
//! there are none. An interactive probe that answers such a row then
//! reads hianime's listing for them once, after it has answered, so
//! the page never waits on it ([`read_later`]). A background probe
//! never asks, and neither does any probe while hianime's breaker
//! refuses. A listing with no extras, or hianime answering that it has
//! no such show, records none, read, for the row's lifetime; a read
//! that fails records nothing, and the next interactive probe asks
//! again. The read writes the extras into the
//! row in place: its window kept, and no fresh proof counted.
//!
//! Extras are known only from hianime's listing, so they depend on
//! hianime even with the direct route: `docs/deferred-work.md`, "Show
//! extras without hianime".

use std::sync::{Arc, PoisonError};

use crate::app::AppState;
use crate::commands::availability::{cache_key, AvailabilityArgs, AvailabilityResponse};

#[path = "availability_extras_kept.rs"]
mod kept;
pub(crate) use kept::{kept_for, kept_versions};

/// Whether every provider behind the direct route refuses — hianime's
/// breaker open, or its rate-limit pause running: the providers a
/// show's extras are read from and played through.
fn source_refusing(state: &AppState) -> bool {
    crate::direct_route::Route::without_direct(state)
        .order
        .iter()
        .all(|p| crate::commands::providers::gate_of(state, *p).is_refusing())
}

/// `answer`, as the page receives it, marked when its extras cannot
/// play now: every provider they play through is down
/// ([`AvailabilityResponse::extras_unreachable`]). The extras
/// stay in it: nothing saved is dropped, and the next answer past the
/// breaker shows them again.
pub(crate) fn mark_unreachable(state: &AppState, answer: &mut AvailabilityResponse) {
    answer.extras_unreachable = !answer.extra_episodes.is_empty() && source_down(state);
}

/// Whether every provider behind the direct route is down: its breaker
/// tripped and nothing has answered through it since, or its pause
/// running. It outlasts the cooldown on purpose: with the route serving
/// every regular episode, nothing on the show's pages need ask hianime
/// again, and extras shown a minute after it tripped would only fail.
pub(crate) fn source_down(state: &AppState) -> bool {
    crate::direct_route::Route::without_direct(state)
        .order
        .iter()
        .all(|p| crate::commands::providers::gate_of(state, *p).is_tripped())
}

/// A row's read, out: the row leaves the set when the read ends,
/// however it ends.
struct Reading {
    reads: Arc<std::sync::Mutex<std::collections::HashSet<String>>>,
    key: String,
}

impl Drop for Reading {
    fn drop(&mut self) {
        self.reads
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .remove(&self.key);
    }
}

/// After an interactive probe answered `got` for `args`: when its
/// extras are unread, read them from hianime's listing in a task of
/// their own, so the answer never waits on it. A background probe, an
/// answer whose extras are read, and a row whose read is already out
/// ask nothing.
pub(crate) fn read_later(
    state: &Arc<AppState>,
    args: &AvailabilityArgs,
    got: &AvailabilityResponse,
) {
    if args.background || !got.available || !got.extras_unread {
        return;
    }
    let Some(id) = args.kitsu_id.as_deref().filter(|id| !id.is_empty()) else {
        return;
    };
    // A hianime that refuses would answer nothing, and each read it
    // failed would add to the failures the route's fallback goes
    // through; the next open past its breaker asks.
    if source_refusing(state) {
        return;
    }
    let mode = if args.mode == "dub" { "dub" } else { "sub" };
    let key = cache_key(id, mode);
    // One read per row at a time, so a page opened twice asks hianime
    // once.
    let reads = Arc::clone(&state.availability_refreshes.extras_reads);
    if !reads
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .insert(key.clone())
    {
        return;
    }
    let out = Reading { reads, key };
    let state = Arc::clone(state);
    let args = args.clone();
    tokio::spawn(crate::meta::anilist_gate::in_class(
        crate::meta::anilist_gate::current_class(),
        async move {
            super::availability_extras_read::read(&state, &args, mode).await;
            drop(out);
        },
    ));
}
