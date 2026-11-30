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
use crate::scraper::provider::ProviderId;

/// Whether `provider`'s listing names a show's extras: every provider's
/// does but the direct route's.
#[must_use]
pub(crate) fn names_extras(provider: Option<ProviderId>) -> bool {
    provider != Some(ProviderId::Megaplay)
}

/// The extras a row written for an answer carries, and whether they
/// are unread: `listed`, read, when the answer is a negative or comes
/// from a listing that names extras; otherwise those of the positive
/// row standing for `kitsu_id` in `mode`, unread unless a listing that
/// names extras gave them, and none, unread, when no positive row
/// stands.
#[must_use]
pub(crate) fn kept_for(
    state: &AppState,
    kitsu_id: Option<&str>,
    mode: &str,
    (available, provider): (bool, Option<ProviderId>),
    listed: Vec<String>,
) -> (Vec<String>, bool) {
    if !available || names_extras(provider) {
        return (listed, false);
    }
    let standing = kitsu_id
        .filter(|id| !id.is_empty())
        .and_then(|id| row(state, &cache_key(id, mode)))
        .filter(|row| row.available);
    match standing {
        Some(row) => {
            // A count-less row from a listing that names extras was
            // written without reading them.
            let unread =
                row.extras_unread || (row.episode_count.is_none() && names_extras(row.provider));
            (row.extra_episodes, unread)
        }
        None => (Vec::new(), true),
    }
}

/// The versions a row written for an answer names: `listed`, unless
/// the answer is a positive from a listing that names none (the direct
/// route plays an entry's one copy), which keeps those of the positive
/// row standing at `key`. A route answer is no evidence that hianime
/// lists one copy only.
#[must_use]
pub(crate) fn kept_versions(
    state: &AppState,
    key: &str,
    (available, provider): (bool, Option<ProviderId>),
    listed: Vec<crate::commands::play_native_versions::VersionInfo>,
) -> Vec<crate::commands::play_native_versions::VersionInfo> {
    if !available || names_extras(provider) || !listed.is_empty() {
        return listed;
    }
    row(state, key)
        .filter(|r| r.available)
        .map(|r| r.versions)
        .unwrap_or_default()
}

pub(super) fn row(state: &AppState, key: &str) -> Option<AvailabilityResponse> {
    let body = crate::cache::meta_cache_get(&state.cache_pool, key)
        .ok()
        .flatten()?;
    serde_json::from_str(&body).ok()
}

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
