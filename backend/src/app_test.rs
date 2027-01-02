//! Tests for `crate::app`. Extracted via `#[path]` so the module's
//! complexity stays out of `app.rs`'s CRAP count.

use super::*;

/// Boot the real `build` path against a staged environment: a
/// tempdir is the profile root (`config::paths::TEST_PROFILE_ROOT_ENV`),
/// and the resource dir carries the `bin/` the packages stage. The
/// root holds on every platform, Windows' known-folder lookup
/// included, so the boot — which creates the cache, migrates it and
/// runs the sweeps — never reaches the machine's own profile.
#[tokio::test]
async fn build_assembles_state_from_a_staged_environment() {
    use crate::config::paths::TEST_PROFILE_ROOT_ENV;
    let _guard = crate::config::paths::TEST_ENV_LOCK
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    let td = tempfile::tempdir().expect("tempdir");
    let resource = td.path().join("resources");
    std::fs::create_dir_all(resource.join("bin")).expect("mkdir resources/bin");

    let saved = std::env::var_os(TEST_PROFILE_ROOT_ENV);
    std::env::set_var(TEST_PROFILE_ROOT_ENV, td.path());

    let built = AppState::build(
        reqwest::Client::new(),
        ProxyOrigin::new("127.0.0.1", 1),
        Some(resource),
    );

    // Restore before asserting so a failure can't leak the root into
    // whichever env-locked test runs next.
    match saved {
        Some(v) => std::env::set_var(TEST_PROFILE_ROOT_ENV, v),
        None => std::env::remove_var(TEST_PROFILE_ROOT_ENV),
    }

    let state = built.expect("build succeeds against the staged env");
    let root = td.path().to_path_buf();
    assert!(state.history_path.starts_with(&root));
    assert!(state.image_cache_dir.starts_with(&root));
    assert!(state.config_path.starts_with(&root));
    assert!(state.state_dir.starts_with(&root));
    assert!(state.image_cache_dir.is_dir(), "image cache dir created");
    assert!(state.bundled_bin.is_some(), "resource bin dir picked up");
    // The flags store waits for the launch refresh the binary
    // spawns rather than claiming to have settled.
    assert!(
        !state.flags.is_settled(),
        "flags wait for the launch refresh"
    );

    // Boot sweeps the script copy an earlier version would have
    // left in the cache root. This staged env never had one, so
    // the report is empty rather than absent.
    assert!(
        state.legacy_sweep.removed.is_empty(),
        "nothing to sweep in a freshly staged cache"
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
        proxy_origin: ProxyOrigin::new("127.0.0.1", 12_345),
        bundled_bin: None,
        legacy_sweep: crate::legacy_script::SweepReport::default(),
        history_path: dirs.history(),
        providers: crate::provider_set::ProviderSet::for_tests(),
        image_cache_dir: dirs.images(),
        cache_pool: crate::cache::open_in_memory().expect("in-mem pool"),
        kitsu: KitsuClient::new(reqwest::Client::new()),
        config_path: dirs.config(),
        state_dir: dirs.state(),
        internal_secret: crate::account::InternalSecret::random(),
        mal_refresh: MalRefreshState::new(),
        account_write_locks: AccountWriteLocks::new(),
        availability_refreshes: crate::commands::availability_refresh::AvailabilityRefreshes::new(),
        ids_reads: crate::commands::IdsReads::new(),
        detail_reads: crate::commands::DetailReads::new(),
        fill_lookups: crate::commands::FillLookups::new(),
        flags: crate::flags::FlagStore::fixed(crate::flags::DECLARED),
    };
    dirs.hold(state)
}

#[test]
fn proxy_state_view_shares_session_table_with_app_state() {
    let app = fake_state();
    let proxy = app.proxy_state();
    // Inserting via one view is visible from the other (same Arc<DashMap>).
    let id = proxy
        .sessions
        .insert(crate::proxy::StreamSession::new_with_kind(
            url::Url::parse("https://example.com/m.m3u8").unwrap(),
            crate::proxy::MediaKind::Hls,
            "https://allmanga.to",
        ));
    assert!(app.sessions.get(&id).is_some());
}

#[cfg(not(windows))]
#[test]
fn resolve_bundled_bin_returns_none_when_resource_dir_is_none() {
    // No resource dir handed in (cargo run from source on Linux,
    // dev Windows without fetch:win-deps) → no bundled dir to
    // resolve. PATH falls through unchanged at every spawn site.
    assert!(resolve_bundled_bin(None).is_none());
}

#[test]
fn resolve_bundled_bin_returns_none_when_bin_subdir_missing() {
    // Resource dir exists but the bundled deps haven't been
    // staged into <resource_dir>/bin (Linux packaging, or a
    // Windows dev build that didn't run fetch:win-deps yet).
    // Tempdir gets cleaned up at scope exit.
    let td = tempfile::tempdir().expect("tempdir");
    // td.path() exists; td.path()/bin does not.
    assert!(resolve_bundled_bin(Some(td.path())).is_none());
}

#[test]
fn resolve_bundled_bin_returns_some_when_bin_subdir_exists() {
    // Production shape: <resource_dir>/bin holds the bundled
    // tools. Helper returns Some(<resource_dir>/bin) so the
    // spawn paths can put it ahead of the caller's PATH.
    let td = tempfile::tempdir().expect("tempdir");
    let bin = td.path().join("bin");
    std::fs::create_dir(&bin).expect("mkdir bin");
    let got = resolve_bundled_bin(Some(td.path()));
    assert_eq!(got.as_deref(), Some(bin.as_path()));
}

#[cfg(all(windows, target_env = "msvc"))]
#[test]
fn the_windows_build_carries_its_own_c_runtime() {
    // A dynamically linked CRT imports vcruntime140.dll, which
    // Windows does not ship and neither does anything in the
    // package — Electron's own binaries carry no copy. On a
    // machine where no other installer has left the VC++
    // redistributable, the backend is then the one piece of the
    // install that cannot start, and the app opens to a shell
    // with nothing behind it.
    //
    // MSVC only, matching the cargo config it verifies: a GNU
    // toolchain links against msvcrt.dll, which Windows ships,
    // and keeps its default linkage.
    //
    // The linkage is fixed when the test binary is built; it is read
    // through black_box so the check stays a test that fails at run
    // time rather than a constant a lint rejects.
    let crt_static = std::hint::black_box(cfg!(target_feature = "crt-static"));
    assert!(
        crt_static,
        "the CRT is linked dynamically; a clean Windows has no vcruntime140.dll"
    );
}

/// Boot `build` with a tempdir as the profile root, after `stage` has
/// put whatever an earlier launch would have left there.
fn build_in_profile(stage: impl FnOnce(&std::path::Path)) -> (tempfile::TempDir, AppState) {
    use crate::config::paths::TEST_PROFILE_ROOT_ENV;
    let _guard = crate::config::paths::TEST_ENV_LOCK
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    let td = tempfile::tempdir().expect("tempdir");
    stage(td.path());
    let saved = std::env::var_os(TEST_PROFILE_ROOT_ENV);
    std::env::set_var(TEST_PROFILE_ROOT_ENV, td.path());
    let built = AppState::build(
        reqwest::Client::new(),
        ProxyOrigin::new("127.0.0.1", 1),
        None,
    );
    match saved {
        Some(v) => std::env::set_var(TEST_PROFILE_ROOT_ENV, v),
        None => std::env::remove_var(TEST_PROFILE_ROOT_ENV),
    }
    (td, built.expect("build succeeds against the staged env"))
}

fn onboarding_record(state: &AppState) -> crate::onboarding::state::Record {
    match crate::onboarding::state::load(&crate::onboarding::state::path_in(&state.state_dir)) {
        crate::onboarding::state::Loaded::Record(r) => r,
        other => panic!("the launch wrote no onboarding record: {other:?}"),
    }
}

/// A profile nothing ran in before is a first-ever install, though the
/// launch itself creates the metadata cache before it returns.
#[tokio::test]
async fn a_launch_in_an_empty_profile_records_a_first_ever_install() {
    let (_td, state) = build_in_profile(|_| {});
    let rec = onboarding_record(&state);
    assert_eq!(rec.installed_in, Some(crate::onboarding::running_version()));
    assert!(rec.baseline_pending);
}

/// Any one of the files an earlier launch leaves makes it an update.
#[tokio::test]
async fn a_launch_in_a_used_profile_records_an_update() {
    let files: [&[&str]; 3] = [
        &["state", "history"],
        &["cache", "metadata.sqlite"],
        &["config", "config.toml"],
    ];
    for parts in files {
        let (_td, state) = build_in_profile(|root| {
            let path = parts
                .iter()
                .fold(root.to_path_buf(), |p, part| p.join(part));
            std::fs::create_dir_all(path.parent().expect("a parent")).expect("mkdir");
            std::fs::write(&path, b"").expect("written");
        });
        let rec = onboarding_record(&state);
        assert_eq!(rec.installed_in, None, "{parts:?}");
        assert!(!rec.baseline_pending, "{parts:?}");
    }
}

/// A release's launch — a build without the `flag-overrides` feature —
/// reads no saved override: with a file beside the config turning every
/// declared flag on, and a test run that asks for overrides, the flags
/// settle off from the test run, as before overrides existed. Built
/// through `AppState::build`, so the store is the launch's own; the same
/// test in a build with the feature finds every flag on. CI's
/// release-features step runs it (`--lib flag`).
#[cfg(not(feature = "flag-overrides"))]
#[test]
fn a_release_launch_reads_no_saved_flag_override() {
    use crate::flags::launch::{plan_from_env, start, TEST_FLAGS_ENV, UNATTENDED_ENV};
    use crate::flags::store::Origin;
    use crate::flags::{FlagValue, DECLARED};
    const OPT_IN_ENV: &str = "ANI_GUI_TEST_FLAG_OVERRIDES";

    let runtime = tokio::runtime::Runtime::new().expect("runtime");
    let _enter = runtime.enter();
    let (_td, state) = build_in_profile(|root| {
        let config = root.join("config");
        std::fs::create_dir_all(&config).expect("mkdir");
        let all_on: serde_json::Map<String, serde_json::Value> = DECLARED
            .iter()
            .map(|d| (d.name.to_string(), serde_json::Value::Bool(true)))
            .collect();
        let file = serde_json::json!({ "overrides": all_on }).to_string();
        std::fs::write(config.join("flag-overrides.json"), file).expect("write");
    });

    let _guard = crate::config::paths::TEST_ENV_LOCK
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    let vars = [UNATTENDED_ENV, OPT_IN_ENV, TEST_FLAGS_ENV];
    let saved: Vec<_> = vars.iter().map(std::env::var_os).collect();
    std::env::set_var(UNATTENDED_ENV, "1");
    std::env::set_var(OPT_IN_ENV, "1");
    std::env::remove_var(TEST_FLAGS_ENV);
    let store = state.flags.clone();
    runtime
        .block_on(async {
            let plan = plan_from_env(None);
            start(store.clone(), reqwest::Client::new(), plan).await
        })
        .expect("join");
    for (v, old) in vars.iter().zip(saved) {
        match old {
            Some(value) => std::env::set_var(v, value),
            None => std::env::remove_var(v),
        }
    }

    assert_eq!(state.flags.origin(), Origin::Test);
    for decl in DECLARED {
        let value = state.flags.current().get(decl.name);
        assert_eq!(value, Some(FlagValue::Bool(false)), "{}", decl.name);
        assert_eq!(state.flags.origin_of(decl), Origin::Test, "{}", decl.name);
    }
}
