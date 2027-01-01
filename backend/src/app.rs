//! `AppState` — the one state value the HTTP API handlers share.
//!
//! Wires together everything the frontend can reach:
//!
//! - the streaming proxy (its session table, app secret, http client,
//!   origin, and the kernel-assigned base URL once the listener is up)
//! - the directory of bundled binaries native resolution spawns
//! - the path of the GUI's own watch-history file
//! - an admission gate for provider traffic so background probes
//!   never hammer the upstream
//!
//! Built once by [`AppState::build`] at backend startup and shared with
//! the API router as `Arc<AppState>`; the proxy router gets the derived
//! [`ProxyState`] instead.

use std::path::PathBuf;

use crate::account::InternalSecret;
use crate::cache::SqlitePool;
use crate::commands::account::AccountWriteLocks;
use crate::config::paths;
use crate::error::{AniError, Result};
use crate::meta::kitsu::KitsuClient;
use crate::meta::mal_user::MalRefreshState;
use crate::proxy::{AppSecret, ProxyOrigin, ProxyState, SessionTable};

/// The one state container the HTTP API handlers share.
#[derive(Clone)]
pub struct AppState {
    /// HMAC secret for stream tokens.
    pub secret: AppSecret,
    /// Live session table (shared with the proxy server).
    pub sessions: SessionTable,
    /// Outbound http client used by the proxy.
    pub proxy_http: reqwest::Client,
    /// The per-host request budget the proxy's fetches on the player's
    /// behalf and a download's subtitle tracks are charged to. One per
    /// app state, since the host counts both against the one address.
    pub host_budget: std::sync::Arc<crate::proxy::host_budget::HostBudget>,
    /// Outbound HTTP client for metadata calls (Kitsu, AniList,
    /// images, GitHub release polls). Separate from
    /// `proxy_http` so these calls carry tight timeouts: the proxy
    /// client's 120s ceiling is sized for streaming bodies, and a
    /// stalled metadata connection could hold a probe handler for two
    /// minutes. Same User-Agent as the proxy client, which a cached
    /// row's liveness probes (`upstream_head_ok`) go out on.
    pub meta_http: reqwest::Client,
    /// Public base URL the frontend uses to reach the proxy
    /// (`http://127.0.0.1:<port>`): the stream lane's origin (see
    /// [`crate::lanes`]), so the player's fetches have a connection
    /// budget of their own. Set after the listeners bind.
    pub proxy_origin: ProxyOrigin,
    /// Directory the packages stage next to the backend binary,
    /// holding the impersonating transport and the download tools.
    /// Computed once in `build()` from the resource dir; searched
    /// ahead of PATH so a bundled binary beats a system install.
    /// `None` on a dev run that hasn't staged the directory.
    pub bundled_bin: Option<PathBuf>,
    /// What the boot-time sweep removed of the script copy earlier
    /// versions maintained. Empty on every launch after the first, and
    /// on installs that never ran one of those versions. Surfaced by
    /// the diagnostics page so the removal is visible rather than
    /// silent.
    pub legacy_sweep: crate::legacy_script::SweepReport,
    /// Path of the app's watch-history file.
    pub history_path: PathBuf,
    /// The providers a walk runs against — their order, one
    /// admission gate each (pacing background probes, breaking the
    /// circuit on consecutive failures so cold caches can't
    /// rate-limit the IP out from under a user's click), and the
    /// origin a test points each one at. Production ships them all;
    /// a test lists the ones it stubs, so a stubbed outage cannot
    /// fall through to a real site.
    pub providers: crate::provider_set::ProviderSet,
    /// On-disk image-cache directory served by the `/api/image` route.
    pub image_cache_dir: PathBuf,
    /// Connection pool for the SQLite metadata cache.
    pub cache_pool: SqlitePool,
    /// Kitsu metadata client (shares the same reqwest pool as the proxy).
    pub kitsu: KitsuClient,
    /// Path to the user's TOML settings file (`config.toml`).
    pub config_path: PathBuf,
    /// `$XDG_STATE_HOME/ani-gui/` — backing store for the watch
    /// history and the account tokens.
    pub state_dir: PathBuf,
    /// Per-process random secret every API request must carry
    /// (`crate::api::gate`), printed in the handshake for the Electron
    /// main process to hand the renderer. A page in a browser cannot
    /// guess it; what it does not keep out is described under "Who the
    /// backend answers" in docs/architecture.md.
    pub internal_secret: InternalSecret,
    /// Shared refresh-coalesce state for MAL. One slot per process —
    /// every `MalProvider` the `provider_for_kind` dispatcher
    /// constructs clones the cheap `Arc` so concurrent refresh
    /// handlers serialize on the same mutex and reuse the same
    /// rotation cache.
    pub mal_refresh: MalRefreshState,
    /// Per-(provider, show) write serialization for tracker write-back.
    /// The un-awaited fan-out can fire overlapping writes for the same
    /// show; this makes the read-then-upsert monotonic guard atomic so a
    /// later-landing lower write can't regress progress. Process-wide; cloned `Arc` is cheap.
    pub account_write_locks: AccountWriteLocks,
    /// Per-(kitsu_id, mode) write ordering for the availability cache.
    /// A user's cache-bypassing re-ask and the page-load lookup can be
    /// in flight together, and the row is INSERT OR REPLACE — so
    /// without this the one that finishes last wins, and the ordinary
    /// lookup landing second reinstates the exact count the re-ask was
    /// sent to replace for the row's whole TTL. Process-wide; cloned
    /// `Arc` is cheap.
    pub availability_refreshes: crate::commands::availability_refresh::AvailabilityRefreshes,
    /// The reads of shows' ids in flight ([`crate::commands::IdsReads`]),
    /// shared with every copy of the state.
    pub ids_reads: crate::commands::IdsReads,
    /// The detail reads in flight ([`crate::commands::DetailReads`]),
    /// shared with every copy of the state.
    pub detail_reads: crate::commands::DetailReads,
    /// The AniList fill lookups in flight
    /// ([`crate::commands::FillLookups`]), shared with every copy of the
    /// state.
    pub fill_lookups: crate::commands::FillLookups,
    /// The remote flags this launch resolved (see [`crate::flags`]).
    /// Starts at the built-in defaults; the launch refresh the binary
    /// spawns fills it without holding up startup.
    pub flags: crate::flags::FlagStore,
}

/// The launch's flag store: pending, and in a build with the Debug
/// page's overrides, saving them beside the config file.
fn launch_flags() -> crate::flags::FlagStore {
    let store = crate::flags::FlagStore::pending(crate::flags::DECLARED);
    #[cfg(feature = "flag-overrides")]
    let store = store.with_overrides_file(crate::config::paths::flag_overrides());
    store
}

impl AppState {
    /// Build state from the resolved proxy origin and the shared http
    /// client. `resource_dir` is the packaged resources directory; its
    /// `bin/` holds the binaries the native resolver and the downloader
    /// spawn.
    ///
    /// # Errors
    /// - [`AniError::Io`] if the history file's parent directory can't be
    ///   resolved (e.g., XDG paths fail on an exotic platform).
    pub fn build(
        proxy_http: reqwest::Client,
        proxy_origin: ProxyOrigin,
        resource_dir: Option<PathBuf>,
    ) -> Result<Self> {
        // Bundled-deps dir lives at `<resource_dir>/bin`, holding the
        // impersonating transport the native resolver spawns plus the
        // downloader's tools. electron-builder stages it through
        // `extraResources`; cargo dev runs get the same path from the
        // `fetch:*-deps` scripts, so playback works without polluting
        // global PATH.
        let bundled_bin = resolve_bundled_bin(resource_dir.as_deref());
        let cache_root = paths::cache_dir().ok_or(AniError::Io)?;
        let state_root = paths::state_dir().ok_or(AniError::Io)?;
        // Earlier versions kept their own copy of the shell script in
        // the cache root and logged every update attempt under the
        // state dir. Nothing reads either now, so both are removed
        // rather than left behind — reported, not silent, through the
        // diagnostics page.
        let legacy_sweep = crate::legacy_script::sweep_legacy_files(&cache_root, &state_root);
        for path in &legacy_sweep.removed {
            tracing::info!(
                path = %path.display(),
                "removed the script copy an earlier version maintained"
            );
        }
        let history_path = paths::gui_history().ok_or(AniError::Io)?;
        let metadata_db = paths::metadata_db().ok_or(AniError::Io)?;
        let config_path = paths::config_file().ok_or(AniError::Io)?;
        // Whether the app ran in this profile before is asked here,
        // before this launch creates the cache: the onboarding record
        // starts as a first-ever install's or an update's
        // (`crate::onboarding::state`).
        crate::onboarding::state::boot(
            &state_root,
            crate::onboarding::state::profile_existed(&[&history_path, &metadata_db, &config_path]),
            crate::onboarding::running_version(),
        );
        let image_cache_dir = paths::image_cache_dir().ok_or(AniError::Io)?;
        std::fs::create_dir_all(&image_cache_dir).map_err(|_| AniError::Io)?;
        if let Some(parent) = metadata_db.parent() {
            std::fs::create_dir_all(parent).map_err(|_| AniError::Io)?;
        }
        // Opening the cache also deletes the rows no reader of this
        // build asks for — families re-keyed or retired, and rows past
        // their lifetime nothing reads past it — reported through the
        // diagnostics page.
        let (cache_pool, cache_reclaim) = crate::cache::open_pool_reclaiming(&metadata_db)?;
        // A test run's AniList stand-in, read before anything asks AniList.
        crate::meta::anilist::stand_in::launch();
        let meta_http = crate::proxy::upstream::build_meta_client();
        let kitsu = KitsuClient::new(meta_http.clone());
        let state_dir = state_root;
        let mut state = Self {
            secret: AppSecret::random(),
            sessions: SessionTable::new(),
            proxy_http,
            host_budget: crate::proxy::host_budget::HostBudget::fresh(),
            meta_http,
            proxy_origin,
            bundled_bin,
            legacy_sweep,
            history_path,
            providers: crate::sources::registry::launch_providers(),
            image_cache_dir,
            cache_pool,
            kitsu,
            config_path,
            state_dir,
            internal_secret: InternalSecret::random(),
            mal_refresh: MalRefreshState::new(),
            account_write_locks: AccountWriteLocks::new(),
            availability_refreshes:
                crate::commands::availability_refresh::AvailabilityRefreshes::new(),
            ids_reads: crate::commands::IdsReads::new(),
            detail_reads: crate::commands::DetailReads::new(),
            fill_lookups: crate::commands::FillLookups::new(),
            flags: launch_flags(),
        };
        // What a provider the app no longer has left in the history
        // and the cache goes before anything is served, so no surface
        // ever reads it; reported through the diagnostics page.
        state.legacy_sweep.cache_reclaim = cache_reclaim;
        state.legacy_sweep.retired_provider = crate::retired_provider::sweep(&state);
        Ok(state)
    }

    /// Configured image-cache size cap, in bytes. Reads from the
    /// user's settings TOML on each call (cheap; sub-millisecond)
    /// so a settings change applies immediately without restarting.
    /// Falls back to the documented default if the file is missing
    /// or unreadable.
    #[must_use]
    pub fn image_cache_cap_bytes(&self) -> u64 {
        let cfg = crate::config::read_config(&self.config_path).unwrap_or_default();
        cfg.image_cache_cap_mb.saturating_mul(1024 * 1024)
    }

    /// Convert into the [`ProxyState`] the proxy router is built with.
    #[must_use]
    pub fn proxy_state(&self) -> ProxyState {
        ProxyState {
            sessions: self.sessions.clone(),
            secret: self.secret.clone(),
            client: self.proxy_http.clone(),
            origin: self.proxy_origin.clone(),
            host_budget: self.host_budget.clone(),
        }
    }
}

/// Resolve the bundled-deps directory next to the backend binary.
/// `<resource_dir>/bin` holds what native resolution spawns and the
/// host may not have: the impersonating transport the provider
/// requires, plus the download tools. Both packaged platforms stage
/// it (`fetch:linux-deps` / `fetch:win-deps`). Returns `Some` only
/// when the dir actually exists, so a dev run that never staged it
/// comes out `None` and the spawn path falls through to PATH.
fn resolve_bundled_bin(resource_dir: Option<&std::path::Path>) -> Option<PathBuf> {
    resource_dir.map(|d| d.join("bin")).filter(|p| p.is_dir())
}

#[cfg(test)]
#[path = "app_test.rs"]
mod tests;
