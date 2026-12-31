//! `app_info` command — meta about the running backend.

use serde::Serialize;

use crate::error::Result;

/// Snapshot of build/runtime info the frontend may want at startup.
#[derive(Debug, Clone, Serialize)]
pub struct AppInfo {
    /// Crate version from Cargo.toml, with a `-dev` marker under the dev profile.
    pub version: String,
    /// Where this build of ani-gui keeps its own watch history.
    pub history_path: String,
    /// `http://127.0.0.1:<port>` for the streaming proxy — the stream
    /// lane's origin, not the API's.
    pub proxy_base_url: String,
    /// What the boot sweep deleted of the script copy earlier versions
    /// kept current (see `crate::legacy_script`). Empty on every launch
    /// after the first and on installs that never ran one of those
    /// versions — which is nearly all of them. Carried here because
    /// the diagnostics page reads nothing else that could report a
    /// file the app removed on the user's behalf.
    pub removed_legacy_paths: Vec<String>,
    /// What the boot sweep over a retired provider's rows changed (see
    /// `crate::retired_provider`): empty on every launch that found
    /// nothing such a provider left.
    pub retired_provider_sweep: crate::retired_provider::RetiredSweepReport,
    /// What the launch's cache reclaim deleted (see `crate::cache::reclaim`):
    /// zero on every launch that found nothing to reclaim.
    pub cache_reclaim: crate::cache::reclaim::ReclaimReport,
}

/// Body of the command. Pure projection of `AppState` fields.
///
/// # Errors
/// Currently never returns an error; signature uses `Result` so a
/// fallible field can be added later without changing callers.
pub fn app_info(state: &crate::app::AppState) -> Result<AppInfo> {
    Ok(AppInfo {
        version: crate::display_version(),
        history_path: state.history_path.display().to_string(),
        proxy_base_url: state.proxy_origin.base.clone(),
        removed_legacy_paths: state
            .legacy_sweep
            .removed
            .iter()
            .map(|p| p.display().to_string())
            .collect(),
        retired_provider_sweep: state.legacy_sweep.retired_provider.clone(),
        cache_reclaim: state.legacy_sweep.cache_reclaim.clone(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::app::AppState;
    use crate::proxy::{AppSecret, ProxyOrigin, SessionTable};
    use std::path::PathBuf;

    #[test]
    fn app_info_advertises_no_bundled_script() {
        // The app resolves natively; there is no script to point at,
        // and a path here would send a reader looking for a component
        // that no longer ships.
        let json = serde_json::to_value(app_info(&fake_state()).expect("info")).expect("json");
        let obj = json.as_object().expect("object");
        assert!(
            !obj.contains_key("ani_cli_path"),
            "app-info still advertises a bundled script: {:?}",
            obj.keys().collect::<Vec<_>>()
        );
    }

    fn fake_state() -> crate::scratch::Scratch<AppState> {
        let dirs = crate::scratch::dir();
        let state = AppState {
            secret: AppSecret::random(),
            sessions: SessionTable::new(),
            proxy_http: reqwest::Client::new(),
            host_budget: crate::proxy::host_budget::HostBudget::fresh(),
            meta_http: reqwest::Client::new(),
            proxy_origin: ProxyOrigin::new("127.0.0.1", 42_337),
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
    fn app_info_reports_what_the_boot_sweep_removed() {
        // The sweep runs once, during backend boot, on installs that
        // carried the copy an earlier version maintained. Reporting it
        // here is what makes the removal visible rather than silent:
        // the diagnostics page reads app-info and has no other channel
        // to learn a file was deleted out from under the user.
        let mut state = fake_state();
        state.legacy_sweep = crate::legacy_script::SweepReport {
            removed: vec![PathBuf::from("/home/u/.cache/ani-gui/ani-cli")],
            ..crate::legacy_script::SweepReport::default()
        };
        let info = app_info(&state).expect("info");
        assert_eq!(
            info.removed_legacy_paths,
            vec!["/home/u/.cache/ani-gui/ani-cli".to_string()]
        );
    }

    #[test]
    fn an_empty_sweep_reports_an_empty_list_not_an_absent_one() {
        // Every launch after the first, and every install that never
        // ran one of those versions. The field is present and empty so
        // the page renders nothing, rather than absent so it breaks.
        let info = app_info(&fake_state()).expect("info");
        assert!(info.removed_legacy_paths.is_empty());
    }

    #[test]
    fn app_info_reports_what_the_retired_provider_sweep_changed() {
        // The sweep removes history rows a newer provider's row
        // supersedes and rewrites the rest; the page says so.
        let mut state = fake_state();
        let report = crate::retired_provider::RetiredSweepReport {
            superseded: vec!["Naruto Shippuden".into()],
            renumbered: vec!["The Separation".into()],
            numbering_rows: 2,
            cache_rows: 51,
        };
        state.legacy_sweep.retired_provider = report.clone();
        let json = serde_json::to_value(app_info(&state).expect("info")).expect("json");
        assert_eq!(
            json["retired_provider_sweep"],
            serde_json::to_value(&report).expect("report")
        );
    }

    #[test]
    fn app_info_reports_what_the_cache_reclaim_deleted() {
        let mut state = fake_state();
        let report = crate::cache::reclaim::ReclaimReport {
            undeclared_rows: 264,
            expired_rows: 735,
        };
        let json = serde_json::to_value(app_info(&state).expect("info")).expect("json");
        assert_eq!(json["cache_reclaim"]["undeclared_rows"], 0);
        state.legacy_sweep.cache_reclaim = report.clone();
        let json = serde_json::to_value(app_info(&state).expect("info")).expect("json");
        assert_eq!(
            json["cache_reclaim"],
            serde_json::to_value(&report).expect("report")
        );
    }

    #[test]
    fn app_info_projects_state_fields() {
        // A path the projection is checked against, never opened:
        // app-info only reports where the history lives.
        let mut s = fake_state();
        s.history_path = PathBuf::from("/home/u/.local/state/ani-gui/history");
        let info = app_info(&s).unwrap();
        // Robust to the dev profile's `-dev` suffix (and any parallel test
        // toggling ANI_GUI_DEV): the version always starts with the crate
        // version.
        assert!(info.version.starts_with(crate::VERSION));
        assert_eq!(info.history_path, "/home/u/.local/state/ani-gui/history");
        assert_eq!(info.proxy_base_url, "http://127.0.0.1:42337");
    }

    #[test]
    fn app_info_serializes_with_snake_case_unchanged() {
        let s = fake_state();
        let info = app_info(&s).unwrap();
        let json = serde_json::to_string(&info).unwrap();
        assert!(json.contains("\"version\""));
        assert!(json.contains("\"history_path\""));
        assert!(json.contains("\"proxy_base_url\""));
    }
}
