//! `proxy_base_url` command — the frontend asks the backend where the
//! local stream proxy is listening so it can build `<video src>` URLs.

use crate::error::Result;

/// Returns `http://127.0.0.1:<port>` (no trailing slash).
///
/// # Errors
/// Currently never errors; returns `Result` for shape consistency with
/// other commands.
pub fn proxy_base_url(state: &crate::app::AppState) -> Result<String> {
    Ok(state.proxy_origin.base.clone())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::app::AppState;
    use crate::proxy::{AppSecret, ProxyOrigin, SessionTable};

    fn make_state(port: u16) -> crate::scratch::Scratch<AppState> {
        let dirs = crate::scratch::dir();
        let state = AppState {
            secret: AppSecret::random(),
            sessions: SessionTable::new(),
            proxy_http: reqwest::Client::new(),
            host_budget: crate::proxy::host_budget::HostBudget::fresh(),
            meta_http: reqwest::Client::new(),
            proxy_origin: ProxyOrigin::new("127.0.0.1", port),
            bundled_bin: None,
            legacy_sweep: crate::legacy_script::SweepReport::default(),
            history_path: dirs.history(),
            providers: crate::provider_set::ProviderSet::for_tests(),
            image_cache_dir: dirs.images(),
            cache_pool: crate::cache::open_in_memory().expect("in-mem pool"),
            kitsu: crate::meta::kitsu::KitsuClient::new(reqwest::Client::new()),
            config_path: dirs.config(),
            state_dir: dirs.state(),
            internal_secret: crate::account::InternalSecret::random(),
            mal_refresh: crate::meta::mal_user::MalRefreshState::new(),
            account_write_locks: crate::commands::account::AccountWriteLocks::new(),
            availability_refreshes:
                crate::commands::availability_refresh::AvailabilityRefreshes::new(),
            ids_reads: crate::commands::IdsReads::new(),
            detail_reads: crate::commands::DetailReads::new(),
            fill_lookups: crate::commands::FillLookups::new(),
            flags: crate::flags::FlagStore::fixed(crate::flags::DECLARED),
        };
        dirs.hold(state)
    }

    #[test]
    fn returns_origin_base_string() {
        let s = make_state(40_000);
        assert_eq!(proxy_base_url(&s).unwrap(), "http://127.0.0.1:40000");
    }
}
