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
//! refuses. A read that fails records nothing, and the next
//! interactive probe asks again. The read writes the extras into the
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

fn row(state: &AppState, key: &str) -> Option<AvailabilityResponse> {
    let body = crate::cache::meta_cache_get(&state.cache_pool, key)
        .ok()
        .flatten()?;
    serde_json::from_str(&body).ok()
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
    let refusing = crate::direct_route::Route::without_direct(state)
        .order
        .iter()
        .all(|p| crate::commands::providers::gate_of(state, *p).is_refusing());
    if refusing {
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
            read(&state, &args, mode).await;
            drop(out);
        },
    ));
}

/// Read the show's extras from hianime's listing and write them to its
/// row, when the row still stands positive with its extras unread. A
/// failed read, or a pick past Kitsu's count whose rows were not read,
/// writes nothing.
async fn read(state: &AppState, args: &AvailabilityArgs, mode: &str) {
    let Some(id) = args.kitsu_id.as_deref() else {
        return;
    };
    let at_start = crate::commands::availability::RowAtStart::read(state, Some(id), mode).await;
    let route = crate::direct_route::Route::without_direct(state);
    let tail = super::kitsu_tail::KitsuTail::for_entry(state, Some(id));
    let recorder = crate::commands::listing_tags::Recorder::new(state);
    let mut attempt = ExtrasAttempt {
        args,
        tail: tail
            .as_ref()
            .map(|t| t as &dyn super::play_native_appended::TailSource),
        heard: &recorder,
    };
    let Ok(attempted) = crate::commands::providers::run_from(
        state,
        &route,
        None,
        crate::scraper::gate::ScrapePriority::Interactive,
        &mut attempt,
    )
    .await
    else {
        return;
    };
    if attempted.value.unread_past.is_some() {
        return;
    }
    let extras =
        crate::commands::play_native_numbering::extra_episode_tags(&attempted.value.episodes);
    let key = cache_key(id, mode);
    crate::commands::availability_refresh::with_row_if_ours(
        &state.availability_refreshes,
        &key,
        at_start.generation,
        false,
        || write_extras(state, &key, &extras),
    )
    .await;
}

/// How many times [`write_extras`] reads a row changed under it again.
const ATTEMPTS: usize = 3;

/// `extras` written into the row at `key` in place, when it still
/// stands positive with its extras unread: its window and every other
/// field kept, and no fresh positive counted, since the read proves
/// nothing about whether the show is carried.
fn write_extras(state: &AppState, key: &str, extras: &[String]) {
    for _ in 0..ATTEMPTS {
        let Ok(Some(seen)) = crate::cache::meta_cache_row(&state.cache_pool, key) else {
            return;
        };
        let Some(stood) = serde_json::from_str::<AvailabilityResponse>(&seen.body)
            .ok()
            .filter(|r| r.available && r.extras_unread)
        else {
            return;
        };
        let Ok(body) = serde_json::to_string(&AvailabilityResponse {
            extra_episodes: extras.to_vec(),
            extras_unread: false,
            ..stood
        }) else {
            return;
        };
        if !matches!(
            crate::cache::meta_cache_rebody(&state.cache_pool, key, &seen, &body),
            Ok(false)
        ) {
            return;
        }
    }
}

/// The pick alone, as a walk the runner can move between providers:
/// the listing is what names the extras.
struct ExtrasAttempt<'r> {
    args: &'r AvailabilityArgs,
    tail: Option<&'r dyn super::play_native_appended::TailSource>,
    heard: &'r dyn crate::commands::listing_tags::ListingSink,
}

#[async_trait::async_trait]
impl crate::commands::providers::Attempt for ExtrasAttempt<'_> {
    type Output = crate::commands::play_native::PickedShow;

    async fn run(
        &mut self,
        provider: &dyn crate::scraper::provider::Provider,
    ) -> std::result::Result<Self::Output, crate::commands::play_native_resolve::NativeError> {
        super::play_native_walk::pick_native_walk_heard(
            provider,
            &self.args.title,
            &self.args.alt_titles,
            self.args.episode_count,
            self.args.year,
            self.args.subtype.as_deref(),
            self.tail,
            Some(self.heard),
        )
        .await
    }

    fn missed_by(&mut self, _provider: ProviderId) {}
}
