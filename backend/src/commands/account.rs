//! Account integration handlers — the per-route bodies the
//! [`crate::api::account`] submodule mounts.
//!
//! Statelessness contract: the backend holds NO session state. Every
//! handler that talks to a provider receives the bearer in the request
//! header (extracted before reaching these functions). Tokens live in
//! Electron's `safeStorage` on disk + renderer memory; the Rust process
//! is a pure proxy + cache.
//!
//! Why: the Rust binary is also the test target (`cargo test`) and
//! can't depend on an Electron runtime to read the keychain. Pushing
//! token persistence to Electron keeps the backend deterministic and
//! testable.
//!
//! Token lifecycle (see `.planning/account-integration.md` §3.4):
//!
//! 1. Renderer → backend `auth_url` → returns URL + state + pkce
//! 2. Renderer → Electron main: open browser, listen on :53682
//! 3. Browser redirects to localhost callback with `?code=&state=`
//! 4. Renderer → backend `exchange_code` → returns Tokens
//! 5. Renderer → Electron main: safeStorage-encrypt + persist
//! 6. Renderer → backend `me` / `list_all` with `Authorization: Bearer`

use std::collections::HashMap;
use std::sync::{Arc, Mutex};

use crate::account::pkce::Pkce;
use crate::account::progress_fit::fit_to_tracker_total;
use crate::account::provider::{
    CurrentEntry, EntryUpdate, ListEntry, ProviderKind, ProviderMediaId, Tokens, UserListProvider,
    UserProfile,
};
use crate::account::status::ListStatus;
use crate::app::AppState;
use crate::cache::{meta_cache_get, meta_cache_put};
use crate::commands::account_failure::{enter, Stage};
use crate::error::{AniError, Result};
use crate::meta::anilist_user::AniListProvider;
use crate::meta::mal_user::MalProvider;

/// The per-show async mutex callers hold across the read + upsert.
type ShowLock = Arc<tokio::sync::Mutex<()>>;
/// Process-wide map of `(provider, Kitsu id)` → its [`ShowLock`]. Keyed on
/// the Kitsu id (not the native media id) so the lock can be taken before
/// `resolve_native_media_id`, serializing the whole resolve→read/write.
type ShowLockMap = Mutex<HashMap<(ProviderKind, String), ShowLock>>;

/// Per-(provider, native media id) serialization for write-back.
///
/// `push_progress` reads `current_progress` before the upsert, and the
/// route callers fire `syncWatchedToTrackers` without awaiting — so two
/// fan-out calls for the same show can both read the same count and the
/// later-landing lower write would regress it.
/// Providers only upsert (no compare-and-set), so the fix is to hold a
/// per-show lock across the read + reconcile + write, making the
/// monotonic guard atomic. The map indirection keeps distinct shows
/// concurrent. Process-wide on [`AppState`] so it spans the separate
/// HTTP requests each un-awaited write becomes; cloned `Arc` is cheap.
///
/// The map grows one entry per show ever written this run — negligible
/// for a desktop session (a binge tops out in the low hundreds), so it
/// isn't pruned.
#[derive(Clone, Default)]
pub struct AccountWriteLocks {
    inner: Arc<ShowLockMap>,
    /// Which connection of each tracker a cache write belongs to.
    pub(crate) epochs: super::account_epoch::AccountEpochs,
    /// Which user each bearer belongs to.
    pub(crate) owners: super::account_owner::OwnerMemo,
    /// Which cached rows a write changed while a full-list read was out.
    pub(crate) cache_revisions: super::account_revisions::CacheRevisions,
}

impl AccountWriteLocks {
    /// An empty lock map. Production builds one at boot and clones the
    /// cheap `Arc` into every `AppState`; tests `new()` per fixture.
    #[must_use]
    pub fn new() -> Self {
        Self::default()
    }

    /// The lock guarding writes to one `(provider, Kitsu id)`. Taken before
    /// native-id resolution so a seed read and a mark-watched write for the
    /// same show serialize across the whole resolve→read/write. The brief
    /// std-mutex section only swaps the `Arc`; the returned async mutex is
    /// what the caller holds across the network round-trips.
    pub(crate) fn for_show(&self, kind: ProviderKind, kitsu_id: &str) -> ShowLock {
        let mut map = self.inner.lock().expect("account write-lock map poisoned");
        Arc::clone(map.entry((kind, kitsu_id.to_owned())).or_default())
    }

    /// The lock guarding read-then-write on one tracker entry. A mapped
    /// write reaches an entry from several Kitsu ids, each with its own
    /// show lock, so the entry's read and write are held under this one.
    pub(crate) fn for_entry(&self, kind: ProviderKind, entry: ProviderMediaId) -> ShowLock {
        // A Kitsu id is digits only, so `entry:` keys never meet a show's.
        self.for_show(kind, &format!("entry:{}", entry.0))
    }

    /// Wait for the lock guarding writes to one `(provider, Kitsu id)`
    /// ([`Self::for_show`]) and hold it until the guard drops.
    pub(crate) async fn hold(
        &self,
        kind: ProviderKind,
        kitsu_id: &str,
    ) -> tokio::sync::OwnedMutexGuard<()> {
        Self::hold_lock(self.for_show(kind, kitsu_id)).await
    }

    /// Wait for the lock guarding read-then-write on one tracker entry
    /// ([`Self::for_entry`]) and hold it until the guard drops.
    pub(crate) async fn hold_entry(
        &self,
        kind: ProviderKind,
        entry: ProviderMediaId,
    ) -> tokio::sync::OwnedMutexGuard<()> {
        Self::hold_lock(self.for_entry(kind, entry)).await
    }

    /// Take `lock`, saying so to a test holding it when it has to wait.
    async fn hold_lock(lock: ShowLock) -> tokio::sync::OwnedMutexGuard<()> {
        match Arc::clone(&lock).try_lock_owned() {
            Ok(guard) => guard,
            Err(_) => {
                // Taken: say so to a test holding it, which can then
                // tell this wait from a caller still on its way.
                #[cfg(test)]
                crate::held::queued(&crate::held::lock_key(&*lock));
                lock.lock_owned().await
            }
        }
    }
}

/// Build a [`UserListProvider`] for the requested provider kind. Used
/// by every route handler that calls into a concrete provider. Takes
/// the whole [`AppState`] so MAL can pull the process-wide refresh
/// coalesce cache off it — without that shared cache, two concurrent
/// handlers each build their own `MalProvider` with its own mutex and
/// both POST the same stale refresh token.
///
/// An in-house provider would add the third branch. Today InHouse
/// returns `None` — the routes that dispatch by slug guard against
/// unsupported kinds at the slug-parse step, but defending here too
/// keeps the dispatcher honest.
#[must_use]
pub fn provider_for_kind(
    state: &Arc<AppState>,
    kind: ProviderKind,
) -> Option<Box<dyn UserListProvider>> {
    let client = state.meta_http.clone();
    match kind {
        ProviderKind::AniList => Some(Box::new(AniListProvider::new(client))),
        ProviderKind::MyAnimeList => Some(Box::new(MalProvider::new(
            client,
            state.mal_refresh.clone(),
        ))),
        ProviderKind::InHouse => None,
    }
}

/// Build the authorize-URL the renderer hands to Electron's
/// `shell.openExternal`. The renderer must persist `state` + the PKCE
/// pair so the exchange-code handler can verify them later (CSRF).
///
/// `state` is generated by the renderer (CSRF token). `pkce` is
/// generated by the renderer per the provider's method requirement
/// (plain for MAL, S256 for the future in-house, ignored by AniList
/// but generated for trait symmetry).
pub fn auth_url(
    state: &Arc<AppState>,
    kind: ProviderKind,
    csrf: &str,
    pkce: &Pkce,
) -> Result<String> {
    let Some(provider) = provider_for_kind(state, kind) else {
        return Err(AniError::Metadata);
    };
    provider.auth_url(pkce, csrf)
}

/// Exchange an OAuth authorization code for tokens. Renderer then
/// passes the returned [`Tokens`] to Electron main for `safeStorage`
/// encryption.
pub async fn exchange_code(
    state: &Arc<AppState>,
    kind: ProviderKind,
    code: &str,
    pkce: &Pkce,
) -> Result<Tokens> {
    let Some(provider) = provider_for_kind(state, kind) else {
        return Err(AniError::Metadata);
    };
    provider.exchange_code(code, pkce).await
}

/// Exchange a refresh token for a fresh token set. The renderer calls
/// this when a persisted token has expired but is still refreshable
/// (MAL's ~1h access token against its long-lived refresh token), then
/// re-persists the result. AniList's provider has no real refresh and
/// returns an error, which the renderer treats as "fall back to
/// reauth".
pub async fn refresh_tokens(
    state: &Arc<AppState>,
    kind: ProviderKind,
    refresh_token: &str,
) -> Result<Tokens> {
    let Some(provider) = provider_for_kind(state, kind) else {
        return Err(AniError::Metadata);
    };
    provider.refresh(refresh_token).await
}

/// Fetch the authenticated user's profile. Routes use this to populate
/// the AccountChip avatar + `/account` page stats.
pub async fn me(state: &Arc<AppState>, kind: ProviderKind, tokens: &Tokens) -> Result<UserProfile> {
    let Some(provider) = provider_for_kind(state, kind) else {
        return Err(AniError::Metadata);
    };
    provider.me(tokens).await
}

/// The user `tokens` belongs to on `kind`, asked of the tracker once
/// per bearer ([`super::account_owner::OwnerMemo`]).
///
/// # Errors
/// [`AniError::Metadata`] for a kind with no provider; otherwise those
/// of `me()`.
pub async fn owner(state: &Arc<AppState>, kind: ProviderKind, tokens: &Tokens) -> Result<String> {
    let Some(provider) = provider_for_kind(state, kind) else {
        return Err(AniError::Metadata);
    };
    state
        .account_write_locks
        .owners
        .owner(kind, provider.as_ref(), tokens)
        .await
}

/// The bearer's own list: its owner as the tracker names it for the
/// bearer ([`owner`]: asked once per bearer, then remembered) — the only
/// identity the backend trusts — then its full list (all statuses),
/// written through the cache under that owner. Returns the
/// freshly-fetched entries.
///
/// # Errors
/// [`AniError::Metadata`] for a kind with no provider; otherwise those
/// of the owner lookup and the list read.
pub async fn list_for_bearer(
    state: &Arc<AppState>,
    kind: ProviderKind,
    tokens: &Tokens,
) -> Result<Vec<ListEntry>> {
    let Some(provider) = provider_for_kind(state, kind) else {
        return Err(AniError::Metadata);
    };
    list_for_bearer_via(state, kind, provider.as_ref(), tokens).await
}

/// [`list_for_bearer`] with the provider injected.
pub(crate) async fn list_for_bearer_via(
    state: &Arc<AppState>,
    kind: ProviderKind,
    provider: &dyn UserListProvider,
    tokens: &Tokens,
) -> Result<Vec<ListEntry>> {
    // The connection the request arrived in, before its first wait.
    let began = (
        state.account_write_locks.epochs.current(kind),
        state
            .account_write_locks
            .cache_revisions
            .start_refresh(kind),
    );
    enter(Stage::Owner);
    let owner = state
        .account_write_locks
        .owners
        .owner(kind, provider, tokens)
        .await?;
    enter(Stage::Read);
    list_all_and_cache_from(state, kind, provider, tokens, &owner, began).await
}

/// The list read and its write-through for `user_id`, with the provider
/// injected, so tests drive it against a wiremock-backed provider.
#[cfg(test)]
pub(crate) async fn list_all_and_cache_via(
    state: &Arc<AppState>,
    kind: ProviderKind,
    provider: &dyn UserListProvider,
    tokens: &Tokens,
    user_id: &str,
) -> Result<Vec<ListEntry>> {
    let began = (
        state.account_write_locks.epochs.current(kind),
        state
            .account_write_locks
            .cache_revisions
            .start_refresh(kind),
    );
    list_all_and_cache_from(state, kind, provider, tokens, user_id, began).await
}

/// The list read and its write-through for a request that arrived in connection
/// epoch and cache revision `began`. A disconnect since purged the cache,
/// and the answer must not fill it again for that account. A write that
/// landed while the read was out cached a newer answer for its row than
/// this one, so that row is left as the write left it; every other row
/// is cached from this answer. The list is read once either way.
async fn list_all_and_cache_from(
    state: &Arc<AppState>,
    kind: ProviderKind,
    provider: &dyn UserListProvider,
    tokens: &Tokens,
    user_id: &str,
    began: (u64, u64),
) -> Result<Vec<ListEntry>> {
    let entries = provider.list_all_for(tokens, user_id).await?;
    let locks = &state.account_write_locks;
    locks
        .epochs
        .write_if_current(kind, began.0, || {
            locks.cache_revisions.cache_refresh(kind, began.1, |keep| {
                crate::account::cache::write_entries_keeping(
                    &state.cache_pool,
                    kind,
                    user_id,
                    &entries,
                    keep,
                )
            })
        })
        .flatten()
        .transpose()?;
    Ok(entries)
}

/// Read the cached list. Used by the home Watch Later rail to
/// avoid an upstream round-trip on every paint.
pub fn cached_list(
    state: &Arc<AppState>,
    kind: ProviderKind,
    user_id: &str,
) -> Result<Vec<ListEntry>> {
    crate::account::cache::list_entries(&state.cache_pool, kind, user_id)
}

/// Drop every cached row for `(kind, user_id)` — called on disconnect.
pub fn clear_cache(state: &Arc<AppState>, kind: ProviderKind, user_id: &str) -> Result<()> {
    state.account_write_locks.owners.forget(kind);
    state.account_write_locks.epochs.purge(kind, || {
        crate::account::cache::clear_user(&state.cache_pool, kind, user_id)
    })
}

/// Drop every cached row for `kind` regardless of `user_id`. The renderer's
/// safeStorage-orphan-disconnect path has no `user_id` to pass — the token file
/// existed but the keychain couldn't decrypt it on hydrate — so we can't run
/// the per-user clear. The API boundary still gates this on the renderer-only
/// internal secret so a cross-origin tab can't wipe a stranger's cache by
/// guessing nothing.
pub fn clear_provider_cache(state: &Arc<AppState>, kind: ProviderKind) -> Result<()> {
    state.account_write_locks.owners.forget(kind);
    state.account_write_locks.epochs.purge(kind, || {
        crate::account::cache::clear_provider(&state.cache_pool, kind)
    })
}

/// Write a single just-synced entry back into the cache so the local
/// snapshot reflects the change without a full resync. Leaves the rest of the
/// user's cached list intact.
pub(crate) fn upsert_cached_entry(
    state: &Arc<AppState>,
    kind: ProviderKind,
    user_id: &str,
    entry: &ListEntry,
) -> Result<()> {
    crate::account::cache_upsert::upsert_entry(&state.cache_pool, kind, user_id, entry)
}

/// Decode the `Authorization: Bearer <token>` header value into a
/// [`Tokens`] envelope. `expires_at_epoch_s` is zero because the
/// header doesn't carry expiry — that's tracked in the renderer's
/// token store and acted on (refresh / reauth) before the handler is
/// called.
#[must_use]
pub fn tokens_from_bearer(bearer: &str) -> Tokens {
    Tokens {
        access_token: bearer.to_owned(),
        refresh_token: None,
        expires_at_epoch_s: 0,
    }
}

/// Build a fresh PKCE pair appropriate for the provider's method
/// requirement. AniList ignores PKCE but we still pick S256 for trait
/// symmetry; MAL requires `plain`.
#[must_use]
pub fn pkce_for_kind(kind: ProviderKind) -> Pkce {
    match kind {
        ProviderKind::MyAnimeList => Pkce::new_plain(),
        ProviderKind::AniList | ProviderKind::InHouse => Pkce::new_s256(),
    }
}

/// Translate the unified [`ListStatus`] into the snake_case string the
/// SQL cache stores. Mirrors `#[serde(rename_all = "snake_case")]`
/// without round-tripping through JSON.
#[must_use]
pub fn status_to_snake(s: ListStatus) -> &'static str {
    match s {
        ListStatus::Planning => "planning",
        ListStatus::Watching => "watching",
        ListStatus::Completed => "completed",
        ListStatus::Paused => "paused",
        ListStatus::Dropped => "dropped",
        ListStatus::Rewatching => "rewatching",
    }
}

/// Inverse of [`status_to_snake`]. Used by [`crate::account::cache`]
/// when reading rows back into typed [`ListEntry`].
#[must_use]
pub fn status_from_snake(s: &str) -> Option<ListStatus> {
    match s {
        "planning" => Some(ListStatus::Planning),
        "watching" => Some(ListStatus::Watching),
        "completed" => Some(ListStatus::Completed),
        "paused" => Some(ListStatus::Paused),
        "dropped" => Some(ListStatus::Dropped),
        "rewatching" => Some(ListStatus::Rewatching),
        _ => None,
    }
}

/// Cap on the renderer-supplied Watch-Later bridge batch. The home
/// rail's largest plausible Plan-to-Watch is a few hundred titles;
/// 500 leaves comfortable headroom while bounding the fan-out cost
/// per request to a fixed worst case, so even a caller holding the
/// launch's secret cannot POST an unbounded `mal_ids` array and burn
/// N concurrent Kitsu requests per call.
pub const WATCH_LATER_BRIDGE_MAX_IDS: usize = 500;

/// Concurrent in-flight Kitsu `/mappings` lookups during the
/// Watch-Later bridge. `lookup_by_mal_id` is
/// uncached so a single rail load could fire up to
/// [`WATCH_LATER_BRIDGE_MAX_IDS`] requests in parallel and trip
/// Kitsu's upstream rate limit (the AniList trending bridge tops
/// out at 25 — well below the throttle threshold — and never hit
/// this; the rail's larger batch exposes it). 8 is well under the
/// observed safe parallelism for `/mappings` and keeps the
/// worst-case rail wall-clock under ~5s while still much faster
/// than serial.
const WATCH_LATER_BRIDGE_CONCURRENCY: usize = 8;

/// Bridge a list of MAL ids to Kitsu refs, preserving input order,
/// dropping ids Kitsu can't map and shows it marks nsfw, and listing a
/// Kitsu show two ids lead to once, at the first (`rail_cards`). Used
/// by the home page's Watch
/// Later rail so cached `user_list_cache` rows render with the same
/// Kitsu metadata + availability filter as the rest of the home.
///
/// Concurrency is capped at [`WATCH_LATER_BRIDGE_CONCURRENCY`] via
/// `buffered(N)` so we don't queue up to 500 outbound Kitsu
/// requests at once.
///
/// Truncates `mal_ids` at [`WATCH_LATER_BRIDGE_MAX_IDS`] before
/// fan-out — the upstream gate (route handler) rejects oversize
/// batches outright, this cap is belt-and-suspenders so a missing
/// route-level check can't be exploited.
///
/// # Errors
/// Never fails the whole batch — individual lookup failures drop the
/// entry from the output. Empty input → empty output.
pub async fn kitsu_for_mal_ids(
    state: &Arc<AppState>,
    mal_ids: Vec<u32>,
) -> Vec<crate::meta::kitsu::KitsuAnimeRef> {
    kitsu_for_mal_ids_with_anilist_base(state, mal_ids, None).await
}

/// How long a resolved MAL → Kitsu mapping is trusted. A MAL id points
/// at the same Kitsu entry for as long as both exist, so this matches
/// [`TITLE_MATCH_TTL`](crate::cache::ttl::TITLE_MATCH_TTL) — an id
/// mapping is at least as stable as a title match.
const MAL_MAP_TTL_SECS: u64 = 30 * 24 * 60 * 60; // 30d

/// How long "nothing maps this id" is trusted. Deliberately far
/// shorter than the positive TTL, and the asymmetry is the point: a
/// miss is the expensive case — it costs a whole AniList
/// `Page(idMal_in:)` query on every rail load — but it is also the one
/// that legitimately changes, because Kitsu adds mappings for fresh
/// seasonal titles within days. A month-long negative would strand a
/// new show's card for a month.
const MAL_MAP_MISS_TTL_SECS: u64 = 24 * 60 * 60; // 1d

/// Cache key for one MAL → Kitsu mapping. Keyed on the bridge's own
/// input rather than on the individual Kitsu lookups inside it, so a
/// hit skips the AniList fallback hop as well as the Kitsu one.
fn mal_map_key(mal_id: u32) -> String {
    format!("{}{mal_id}", crate::cache::families::KITSU_MAL_MAP)
}

/// The cached answer for one id: `Some(kitsu_id)` resolved,
/// `Some(None)` known-unmappable, `None` never asked.
///
/// An empty body is the known-unmappable marker — a Kitsu id is never
/// empty, so the two cannot be confused.
fn cached_mal_map(state: &Arc<AppState>, mal_id: u32) -> Option<Option<String>> {
    match meta_cache_get(&state.cache_pool, &mal_map_key(mal_id)) {
        Ok(Some(body)) if body.is_empty() => Some(None),
        Ok(Some(body)) => Some(Some(body)),
        // A cache read that failed is not evidence about the mapping;
        // fall through to the network rather than inventing a miss.
        _ => None,
    }
}

/// Record what the bridge resolved, so the next rail load does not ask
/// again. Best-effort: a failed write costs a repeat lookup, nothing
/// more.
fn remember_mal_map(state: &Arc<AppState>, mal_id: u32, kitsu_id: Option<&str>) {
    let (body, ttl) = match kitsu_id {
        Some(id) => (id, MAL_MAP_TTL_SECS),
        None => ("", MAL_MAP_MISS_TTL_SECS),
    };
    let _ = meta_cache_put(&state.cache_pool, &mal_map_key(mal_id), body, ttl);
}

/// [`kitsu_for_mal_ids`] with the AniList endpoint override exposed
/// for tests (the fallback hop below hits AniList). Production passes
/// `None` via the public wrapper.
pub(crate) async fn kitsu_for_mal_ids_with_anilist_base(
    state: &Arc<AppState>,
    mal_ids: Vec<u32>,
    anilist_base: Option<&str>,
) -> Vec<crate::meta::kitsu::KitsuAnimeRef> {
    use futures_util::stream::{self, StreamExt};

    let bounded = mal_ids
        .into_iter()
        .take(WATCH_LATER_BRIDGE_MAX_IDS)
        .collect::<Vec<_>>();
    // Phase 0: whatever a previous load already resolved. A mapping
    // does not change, so re-asking Kitsu for one is repeat traffic —
    // per id, on every home mount. `Some(None)` is a remembered
    // dead end and short-circuits the AniList hop below too.
    let known: Vec<Option<Option<String>>> = bounded
        .iter()
        .map(|&mal_id| cached_mal_map(state, mal_id))
        .collect();

    // Phase 1: the direct Kitsu lookup, one slot per input id so the
    // fallback fill below preserves input order. Ids phase 0 already
    // answered skip it — including the ones it answered "no".
    // Each entry carries whether the direct route ANSWERED, not just
    // whether it found something. The fallback needs that distinction:
    // it may only record a dead end when both routes had their say.
    let phase1: Vec<(Option<crate::meta::kitsu::KitsuAnimeRef>, bool)> =
        stream::iter(bounded.iter().copied().zip(known.iter().cloned()))
            .map(|(mal_id, cached)| {
                let kitsu = state.kitsu.clone();
                let state = state.clone();
                async move {
                    if let Some(hit) = cached {
                        // Known-unmappable stays None and is filtered
                        // out of phase 2 below; a known id is read
                        // through the anime-detail cache, which is
                        // where its card already lives.
                        let Some(id) = hit else {
                            return (None, true);
                        };
                        let card = crate::commands::kitsu::kitsu_anime_detail(&state, &id)
                            .await
                            .ok();
                        return (card, true);
                    }
                    // `Ok(None)` is Kitsu saying it has no MAL mapping
                    // — a real answer the fallback may draw a dead end
                    // from. `Err` is Kitsu not saying, which must not
                    // let the fallback conclude anything.
                    match kitsu.lookup_by_mal_id(mal_id).await {
                        Ok(found) => {
                            if let Some(ref r) = found {
                                remember_mal_map(&state, mal_id, Some(&r.id));
                                // The mappings sideload already handed
                                // us the whole card; without this the
                                // next load would fetch it again.
                                crate::commands::kitsu::warm_anime_detail_cache(&state, r);
                            }
                            (found, true)
                        }
                        Err(_) => (None, false),
                    }
                }
            })
            .buffered(WATCH_LATER_BRIDGE_CONCURRENCY)
            .collect()
            .await;
    let direct_answered: Vec<bool> = phase1.iter().map(|(_, ok)| *ok).collect();
    let mut slots: Vec<Option<crate::meta::kitsu::KitsuAnimeRef>> =
        phase1.into_iter().map(|(card, _)| card).collect();
    // Phase 2: Kitsu hasn't MAL-mapped the misses (fresh seasonal
    // titles) — resolve ALL of them to AniList ids in batched
    // Page(idMal_in:) queries, one per 50-chunk unless AniList cuts its
    // page (a per-miss Media(idMal:) call could burn AniList's 30
    // req/min budget on a single big rail load; only a MAL id several
    // media record is asked singly), then look each up under
    // Kitsu's anilist/anime mapping. Same gap resolve_native_media_id
    // works around in the write direction; without this the
    // just-written entry never renders in the rail. A failed batch
    // degrades to dropping those cards for this load, as before.
    //
    // An id phase 0 answered "nothing maps this" is NOT a miss for
    // this purpose: it already came through here once and got the same
    // answer, and re-entering would put it straight back into the
    // AniList query this cache exists to avoid.
    let misses: Vec<(usize, u32)> = slots
        .iter()
        .enumerate()
        .filter(|(i, slot)| slot.is_none() && known[*i].is_none())
        .map(|(i, _)| (i, bounded[i]))
        .collect();
    if !misses.is_empty() {
        let miss_ids: Vec<u32> = misses.iter().map(|&(_, mal_id)| mal_id).collect();
        // Keep the failure distinguishable from an empty answer. The
        // old `unwrap_or_default()` flattened a transport / upstream /
        // parse error into "AniList knows none of these", which then
        // got written as a dead end for a day — so one blip hid those
        // cards long after AniList recovered. `None` here means nobody
        // said anything, and nothing about these ids is recorded.
        // `Some` is an answer, whether AniList gave it to this request
        // or the id cache (`anilist_ids`) kept it from an earlier one —
        // at most a day old for a negative — so a dead end recorded
        // below may rest on a negative up to a day older than the rail
        // load that writes it.
        let mal_to_anilist = super::anilist_ids::media_ids_for_mals(state, &miss_ids, anilist_base)
            .await
            .ok();
        let anilist_answered = mal_to_anilist.is_some();
        let mal_to_anilist = mal_to_anilist.unwrap_or_default();
        let filled: Vec<(usize, Option<crate::meta::kitsu::KitsuAnimeRef>)> = stream::iter(misses)
            .map(|(i, mal_id)| {
                let kitsu = state.kitsu.clone();
                let anilist_id = mal_to_anilist.get(&mal_id).copied();
                let state = state.clone();
                // A dead end is a conclusion and needs both routes to
                // have spoken. If the direct route errored, this id is
                // still worth trying here — but whatever comes back
                // must not be written down as final.
                let may_record_dead_end = direct_answered[i];
                async move {
                    let Some(anilist_id) = anilist_id else {
                        // Only a dead end if AniList actually answered.
                        // If the batch failed, this id is simply
                        // unasked and must stay that way.
                        if anilist_answered && may_record_dead_end {
                            remember_mal_map(&state, mal_id, None);
                        }
                        return (i, None);
                    };
                    // `Ok(None)` is Kitsu saying it has no such
                    // mapping — a real dead end. `Err` is Kitsu not
                    // saying, which is not evidence about anything and
                    // must not be written.
                    match kitsu.lookup_by_anilist_id(anilist_id).await {
                        Ok(found) => {
                            // A positive is always safe to record; a
                            // negative only when the direct route
                            // answered too.
                            if found.is_some() || may_record_dead_end {
                                remember_mal_map(
                                    &state,
                                    mal_id,
                                    found.as_ref().map(|r| r.id.as_str()),
                                );
                            }
                            if let Some(ref r) = found {
                                crate::commands::kitsu::warm_anime_detail_cache(&state, r);
                            }
                            (i, found)
                        }
                        Err(_) => (i, None),
                    }
                }
            })
            .buffered(WATCH_LATER_BRIDGE_CONCURRENCY)
            .collect()
            .await;
        for (i, r) in filled {
            slots[i] = r;
        }
    }
    rail_cards(slots.into_iter().flatten().collect())
}

/// The bridged cards as the Watch Later rail lists them: each Kitsu
/// show once, as its first card, the rest in input order. Two MAL ids
/// can lead to the same Kitsu show, and the rail keys its cards by
/// Kitsu id, so a show handed to it twice would be a duplicate key.
///
/// A show Kitsu marks nsfw is left out: Kitsu hides it from search,
/// browse and its own anime pages, and only the mappings lookup names
/// it. Its mapping is still remembered, as any card's is, so the next
/// load does not bridge it again; the cut is made here, on every card,
/// whether a load resolved it just now or from what an earlier one
/// cached.
fn rail_cards(
    cards: Vec<crate::meta::kitsu::KitsuAnimeRef>,
) -> Vec<crate::meta::kitsu::KitsuAnimeRef> {
    let mut seen = std::collections::HashSet::new();
    crate::meta::kitsu::drop_nsfw(cards)
        .into_iter()
        .filter(|c| seen.insert(c.id.clone()))
        .collect()
}

/// Resolve a show's Kitsu id into the provider-native media id needed
/// by `update_entry`: MAL's anime id for MyAnimeList, AniList's
/// numeric `mediaId` for AniList. `Ok(None)` when no mapping route
/// reaches the provider — a non-error "nothing to push" so the
/// mark-watched fan-out skips it rather than reporting a failure.
/// `anilist_base` overrides the AniList endpoint in tests; production
/// passes `None`.
///
/// The primary route pivots on the show's MAL id from Kitsu's
/// mappings (MAL directly; AniList via `Media(idMal:)`). But fresh
/// seasonal shows often carry only the `anilist/anime` mapping —
/// Yani Neko (Kitsu 50551) stayed unwritable on every tracker for
/// months that way — so each provider falls back to that direct
/// mapping when the MAL pivot yields nothing: AniList uses it as-is,
/// MAL bridges it through AniList's `Media(id:){idMal}`. The
/// fallbacks only fire where the primary route returns `None`, so
/// shows that resolved before resolve to the same ids.
///
/// This is the live id-lookup foundation for write-back: both
/// providers' `update_entry` upsert, so resolving the native id is
/// all that's needed to push progress to a show — including one not
/// yet on the user's list (the basis for currently-watching tracking).
pub(crate) async fn resolve_native_media_id(
    state: &Arc<AppState>,
    kind: ProviderKind,
    kitsu_id: &str,
    anilist_base: Option<&str>,
) -> Result<Option<ProviderMediaId>> {
    let ids = super::external_ids::external_ids_for(state, kitsu_id).await?;
    match kind {
        // MAL's anime id IS the mapped MAL id; else anilist mapping →
        // AniList's recorded idMal.
        ProviderKind::MyAnimeList => {
            if let Some(mal_id) = ids.mal {
                return Ok(Some(ProviderMediaId(mal_id)));
            }
            let Some(anilist_id) = ids.anilist else {
                return Ok(None);
            };
            let mal_id =
                super::anilist_ids::mal_id_for_media_id(state, anilist_id, anilist_base).await?;
            Ok(mal_id.map(ProviderMediaId))
        }
        // AniList keys on its own numeric mediaId: MAL bridge first
        // (unchanged primary), direct anilist/anime mapping second.
        ProviderKind::AniList => {
            if let Some(mal_id) = ids.mal {
                let media_id = super::anilist_ids::media_id_for_mal(
                    state,
                    mal_id,
                    anilist_base,
                    crate::meta::anilist_gate::Purpose::TrackerIds,
                )
                .await?;
                if media_id.is_some() {
                    return Ok(media_id.map(ProviderMediaId));
                }
            }
            Ok(ids.anilist.map(ProviderMediaId))
        }
        // In-house provider has no external id space yet.
        ProviderKind::InHouse => Ok(None),
    }
}

/// Build a validated [`EntryUpdate`] from the renderer's wire fields.
/// Rejects two malformed shapes:
///
/// - an all-absent update (no status, progress, or score) — since
///   both providers' `update_entry` upsert, an empty update would
///   create a list row with upstream defaults instead of being a
///   no-op;
/// - a `status` string that isn't a recognized unified value — a typo
///   silently dropped to `None` would make a bad request look like a
///   successful (but empty) update.
///
/// Both surface as [`AniError::Metadata`], matching how the account
/// routes already treat malformed input (bad provider slug).
pub fn build_entry_update(
    status: Option<&str>,
    progress_episodes: Option<u32>,
    score_0_to_100: Option<u8>,
) -> Result<EntryUpdate> {
    let status = match status {
        None => None,
        Some(s) => Some(status_from_snake(s).ok_or(AniError::Metadata)?),
    };
    if status.is_none() && progress_episodes.is_none() && score_0_to_100.is_none() {
        return Err(AniError::Metadata);
    }
    Ok(EntryUpdate {
        status,
        progress_episodes,
        score_0_to_100,
        repeat_count: None,
    })
}

/// Reconcile a write against the tracker's `current` list entry so the
/// write-back stays monotonic and status-preserving, returning the
/// fields still worth sending (or `None` when nothing actionable
/// remains, so the caller skips the write entirely).
///
/// Progress: if the requested count wouldn't
/// advance `current` (a replay / the Previous button) the progress field
/// is dropped — never decrease the count.
///
/// Status: the fan-out only ever sends `Completed` (a finished finale),
/// otherwise it sends no status. This helper fills the rest in:
///   - a `Completed` write is always kept, even at unchanged progress —
///     finishing a series is a valid forward move;
///   - a status-less *advancing* progress write promotes a planning row
///     (or a not-yet-on-the-list show) to `Watching` so a Plan-to-Watch
///     title leaves Watch Later, but leaves any
///     other status untouched — preserving `Rewatching` (AniList's; the
///     caller hands a MAL rewatching row in as the Watching row MAL lists)/
///     `Completed`/`Paused`;
///   - a non-advancing `Watching` is dropped (it could only downgrade or
///     no-op).
pub fn reconcile_monotonic(
    mut update: EntryUpdate,
    current: Option<CurrentEntry>,
) -> Option<EntryUpdate> {
    let current_progress = current.map(|c| c.progress_episodes);
    // Whether this write carries a watch event at all — captured before
    // the non-advance branch may strip the progress field, so the
    // planning promotion below still fires on a non-advancing write.
    let is_watch_event = update.progress_episodes.is_some();
    let advances = match (current_progress, update.progress_episodes) {
        (Some(c), Some(p)) => p > c,
        _ => true,
    };
    if !advances {
        update.progress_episodes = None;
        if update.status == Some(ListStatus::Watching) {
            update.status = None;
        }
    }
    // Preserve a rewatching/repeating row at the finale: the fan-out sends
    // Completed when a finished series' last episode is watched, but completing
    // a row that's mid-rewatch would clear AniList's REPEATING, which AniList
    // closes itself at its total. Drop the Completed status so the rewatch
    // state survives; any advancing progress field still flows below. A MAL
    // row reaches here as MAL lists it ([`reconcile_for`]): MAL has no
    // rewatch status, so its rewatching row is a Watching one, and the
    // finale completes it.
    if update.status == Some(ListStatus::Completed)
        && current.map(|c| c.status) == Some(ListStatus::Rewatching)
    {
        update.status = None;
    }
    // Promote a planning / not-yet-listed row to Watching on ANY watch
    // event, advancing or not (a planning row
    // already at the same/higher count must still leave Watch Later),
    // but leave every other status untouched — preserving
    // rewatching/paused/completed.
    if is_watch_event && update.status.is_none() {
        let promote = match current {
            None => true,
            Some(c) => c.status == ListStatus::Planning,
        };
        if promote {
            update.status = Some(ListStatus::Watching);
        }
    }
    (!update.is_empty()).then_some(update)
}

/// [`reconcile_monotonic`] against `row` as `kind` keeps it
/// ([`CurrentEntry::as_kept_by`]), closing a MAL rewatch the write
/// completes. MAL has no rewatch status: its rewatch is a Watching row
/// with `is_rewatching` set, so the reconcile sees a Watching row and a
/// finished show's finale completes it. Completing it there is finishing
/// the rewatch, so the entry's count of finished rewatches goes up by
/// one — from the count `row` was read with, and not at all when the
/// read did not carry one, so the count is never written lower. AniList
/// closes its REPEATING row itself and is reconciled as before.
pub fn reconcile_for(
    kind: ProviderKind,
    update: EntryUpdate,
    row: Option<CurrentEntry>,
) -> Option<EntryUpdate> {
    let mut update = reconcile_monotonic(update, row.map(|r| r.as_kept_by(kind)))?;
    let closes_a_rewatch = kind == ProviderKind::MyAnimeList
        && update.status == Some(ListStatus::Completed)
        && row.is_some_and(|r| r.status == ListStatus::Rewatching);
    if closes_a_rewatch {
        update.repeat_count = row
            .and_then(|r| r.times_rewatched)
            .map(|n| n.saturating_add(1));
    }
    Some(update)
}

/// Push `update` (progress / status / score) to a connected tracker
/// for the show identified by its Kitsu id. Called once per connected
/// provider by the mark-watched fan-out, each with that provider's
/// bearer.
///
/// Returns `Ok(None)` when the show can't be mapped to the provider
/// (no MAL mapping, or AniList doesn't index it) — a non-error "nothing
/// to push" so the fan-out treats it as a skip, not a failure.
/// `Ok(Some(entry))` carries the upserted entry (both providers'
/// `update_entry` create the list row if absent — the basis for
/// currently-watching tracking).
pub async fn push_progress(
    state: &Arc<AppState>,
    kind: ProviderKind,
    tokens: &Tokens,
    kitsu_id: &str,
    update: EntryUpdate,
) -> Result<Option<ListEntry>> {
    push_progress_with_anilist_base(state, kind, tokens, kitsu_id, update, None).await
}

/// Inner `push_progress` with the AniList endpoint override threaded
/// through to `resolve_native_media_id`. Production calls
/// `push_progress` (base `None`); tests pass a wiremock URI.
async fn push_progress_with_anilist_base(
    state: &Arc<AppState>,
    kind: ProviderKind,
    tokens: &Tokens,
    kitsu_id: &str,
    update: EntryUpdate,
    anilist_base: Option<&str>,
) -> Result<Option<ListEntry>> {
    let provider = provider_for_kind(state, kind);
    push_progress_resolved_via(
        state,
        kind,
        provider.as_deref(),
        tokens,
        kitsu_id,
        update,
        anilist_base,
    )
    .await
}

/// [`push_progress_with_anilist_base`] with the provider injected:
/// the per-show lock, the native-id resolve, then the monotonic
/// write-back. `None` is a kind with no provider, which
/// fails only once the show resolves.
pub(crate) async fn push_progress_resolved_via(
    state: &Arc<AppState>,
    kind: ProviderKind,
    provider: Option<&dyn UserListProvider>,
    tokens: &Tokens,
    kitsu_id: &str,
    update: EntryUpdate,
    anilist_base: Option<&str>,
) -> Result<Option<ListEntry>> {
    // The connection the request arrived in, before its first wait.
    let began = state.account_write_locks.epochs.current(kind);
    // Take the per-show lock BEFORE resolving the native id, keyed on the
    // Kitsu id, so this write serializes with the editor's seed read (which
    // takes the same lock) across the whole resolve→read/write — closing the
    // window where a read could resolve, win the lock, and read a value this
    // write is about to change. Held across the GET +
    // upsert since providers only upsert (no compare-and-set).
    let _write_guard = state.account_write_locks.hold(kind, kitsu_id).await;
    enter(Stage::Resolve);
    let native = resolve_native_media_id(state, kind, kitsu_id, anilist_base).await?;
    let Some(provider) = provider else {
        return Err(AniError::Metadata);
    };
    // Read through the show's episode map: an episode the tracker files
    // under another entry, or under another number, goes there; a show
    // Kitsu resolves to nothing writes only where the map files it
    // under an entry a prequel resolves to.
    let ask = super::tracker_map::MapAsk {
        state,
        kind,
        provider,
        tokens,
        anilist_base,
    };
    super::account_mapped::push_progress_mapped_at(&ask, kitsu_id, native, update, began).await
}

/// The monotonic write-back with the provider injected, so tests drive
/// it against a wiremock-backed provider (the public path builds the
/// real one), noting the connection epoch here: see
/// [`push_progress_from`].
#[cfg(test)]
pub(crate) async fn push_progress_via(
    state: &Arc<AppState>,
    kind: ProviderKind,
    provider: &dyn UserListProvider,
    tokens: &Tokens,
    native: ProviderMediaId,
    update: EntryUpdate,
) -> Result<Option<ListEntry>> {
    let began = state.account_write_locks.epochs.current(kind);
    push_progress_from(state, kind, provider, tokens, native, update, began).await
}

/// The monotonic write-back for a request that arrived in connection
/// epoch `began`: a disconnect since purged the cache, and the
/// write-through must not undo that. The per-show lock is held by the
/// caller ([`push_progress_resolved_via`]) across resolve → this read →
/// reconcile → write → cache write-through, so the read-then-write
/// monotonic guard is atomic: the route callers fire
/// syncWatchedToTrackers without awaiting, so two writes for the same
/// show would otherwise both read the same count and the later-landing
/// lower one would regress it.
pub(crate) async fn push_progress_from(
    state: &Arc<AppState>,
    kind: ProviderKind,
    provider: &dyn UserListProvider,
    tokens: &Tokens,
    native: ProviderMediaId,
    update: EntryUpdate,
    began: u64,
) -> Result<Option<ListEntry>> {
    // Monotonic guard: reconcile
    // the write against the tracker's current count so a replay can't
    // regress progress or downgrade a finished show, while still letting
    // a completion through at unchanged progress. Reading current
    // progress costs one bearer-scoped GET per write — only when the
    // write carries progress, and the only authoritative source (the
    // local cache is empty until the user syncs their list).
    let _entry_guard = state.account_write_locks.hold_entry(kind, native).await;
    if update.progress_episodes.is_none() {
        return write_through(state, kind, provider, tokens, native, update, began).await;
    }
    // A tracker that no longer has the entry is sent nothing.
    enter(Stage::Read);
    let Some(media) = AniError::unless_absent(provider.tracked_media(tokens, native).await)? else {
        return Ok(None);
    };
    push_progress_read(state, kind, provider, tokens, native, update, media, began).await
}

/// [`push_progress_from`] with the tracker's media already read: the
/// count is fitted to the tracker's own total — nothing exceeds a
/// shorter entry, and a finale completes only where the total is
/// unknown or equals the episode — then reconciled to stay monotonic,
/// then written.
#[allow(clippy::too_many_arguments)]
pub(crate) async fn push_progress_read(
    state: &Arc<AppState>,
    kind: ProviderKind,
    provider: &dyn UserListProvider,
    tokens: &Tokens,
    native: ProviderMediaId,
    update: EntryUpdate,
    media: crate::account::provider::TrackedMedia,
    began: u64,
) -> Result<Option<ListEntry>> {
    let update = fit_to_tracker_total(update, media.episodes);
    let Some(update) = reconcile_for(kind, update, media.entry) else {
        return Ok(None);
    };
    write_through(state, kind, provider, tokens, native, update, began).await
}

/// Write `update` to `native` and the cache through, or nothing when
/// the update is empty ([`EntryUpdate::is_empty`]) — a no-op, `None` —
/// or when the tracker answers that it no longer has `native`, `None`.
///
/// The cache is written HERE, under the per-show lock — not in the
/// route afterwards. Deferring it released the lock first, so a stale
/// mark-watched write-through could land after an explicit downward
/// correction and clobber it.
/// Inside the lock it's serialized with the explicit editor's
/// force-upsert, so no stale write lingers; the monotonic upsert still
/// guards two racing mark-watched writes. Best-effort, and only in the
/// connection epoch `began` the request arrived in: a disconnect since
/// purged the cache, and the write-through must not undo that.
#[allow(clippy::too_many_arguments)]
pub(crate) async fn write_through(
    state: &Arc<AppState>,
    kind: ProviderKind,
    provider: &dyn UserListProvider,
    tokens: &Tokens,
    native: ProviderMediaId,
    update: EntryUpdate,
    began: u64,
) -> Result<Option<ListEntry>> {
    if update.is_empty() {
        return Ok(None);
    }
    enter(Stage::Owner);
    let owner = super::account_owner::before_write(state, kind, provider, tokens).await?;
    // A tracker that no longer has the entry wrote nothing, and nothing
    // is cached as written.
    enter(Stage::Write);
    let Some(entry) =
        super::account_absent::update_unless_absent(provider, tokens, native, update).await?
    else {
        return Ok(None);
    };
    let owner = super::account_owner::after_write(state, kind, provider, tokens, owner).await;
    super::account_owner::cache_row(state, kind, began, native.0, owner.as_deref(), |owner| {
        upsert_cached_entry(state, kind, owner, &entry)
    });
    Ok(Some(entry))
}

#[cfg(test)]
#[path = "account_test.rs"]
mod tests;

#[cfg(test)]
#[path = "account_key_test.rs"]
mod key_tests;

#[cfg(test)]
#[path = "account_rail_cards_test.rs"]
mod rail_cards_tests;

#[cfg(test)]
#[path = "account_reconcile_for_test.rs"]
mod reconcile_for_tests;

#[cfg(test)]
#[path = "account_resolve_test.rs"]
mod resolve_tests;

#[cfg(test)]
#[path = "account_interleave_prop_test.rs"]
mod interleave_prop_tests;
