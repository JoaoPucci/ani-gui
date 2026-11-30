//! XDG-aware path resolution.
//!
//! On Linux: respects `$XDG_CONFIG_HOME`, `$XDG_CACHE_HOME`,
//! `$XDG_STATE_HOME`. On macOS: uses `~/Library/Application Support` and
//! friends per `directories-next`. On Windows: `%APPDATA%`.
//!
//! The watch history is the GUI's own, under its state dir. It used
//! to be pinned to the path the CLI writes; see `gui_history` for why
//! that stopped being worth doing.
//!
//! A test harness can root the whole profile in one folder of its own
//! with [`TEST_PROFILE_ROOT_ENV`]; see [`test_profile_root`]. Nothing
//! but the test harnesses sets it, and a launch without it resolves
//! exactly as described here.

use std::path::PathBuf;

use directories_next::ProjectDirs;

/// Cross-platform "where's the user's home dir" — returns whatever
/// `$HOME` / `%USERPROFILE%` points at without consulting `/etc/passwd`
/// or other platform-level fallbacks. The state/history/download
/// resolvers below use this so a test can `set_var("HOME", …)` and
/// see the change reflected, and so a Windows machine without a
/// MSYS-style `$HOME` still resolves via the native `%USERPROFILE%`.
fn home_dir_xplat() -> Option<PathBuf> {
    std::env::var_os("HOME")
        .or_else(|| std::env::var_os("USERPROFILE"))
        .map(PathBuf::from)
}

/// Test harnesses only: when set to a non-empty value, every profile
/// path the backend resolves lies under that folder, on every
/// platform. `tests/arch/test_profile_root.sh` holds its name to the
/// backend's own tests and this module.
pub const TEST_PROFILE_ROOT_ENV: &str = "ANI_GUI_TEST_PROFILE_ROOT";

/// The folder [`TEST_PROFILE_ROOT_ENV`] names, when it names one.
///
/// It exists because the integration tests that spawn the real binary
/// could not otherwise keep it off the machine's own profile on
/// Windows. On Linux the XDG variables and `HOME` redirect every
/// folder, and on macOS `HOME` does, but Windows resolves them through
/// the known-folder API, which no variable redirects — so a test run
/// there read, migrated and swept the developer's dev profile, and a
/// release-mode run would have done it to the installed app's. It
/// also gives the tests one layout to find files by on every platform,
/// where macOS otherwise keeps them under the home's `Library`.
///
/// Under the root the layout is fixed and carries no app name, the
/// root being the test's own: `config/config.toml`, `cache/` (with
/// `images/`, `metadata.sqlite`, `remote-flags.json`), `state/` (with
/// `history`), `data/logs/`, and `downloads/` as the default download
/// folder. It is consulted ahead of every other source, the XDG
/// variables, `HOME` and the dev profile included.
fn test_profile_root() -> Option<PathBuf> {
    std::env::var_os(TEST_PROFILE_ROOT_ENV)
        .filter(|v| !v.is_empty())
        .map(PathBuf::from)
}

const QUALIFIER: &str = "net";
const ORG: &str = "thirdmovement";
const APP: &str = "ani-gui";
const APP_DEV: &str = "ani-gui-dev";

/// Whether ani-gui-owned dirs resolve under the dev profile
/// (`ani-gui-dev`) rather than production (`ani-gui`). Pure so the
/// policy is testable independent of the caller's build profile.
///
/// True when *either*:
/// - the build is a debug build (`debug_build`) — this is the decisive
///   signal, because the only ani-gui binary that ships to users is
///   built `--release`. Any source-built backend is a debug build,
///   including the documented standalone dev flow that runs without
///   Electron and so never sees `ANI_GUI_DEV`; or
/// - `ANI_GUI_DEV` is set (`env_dev`) — lets a release build opt into
///   the dev dir explicitly (e.g. testing a packaged build's migration
///   against throwaway data).
const fn is_dev_profile(env_dev: bool, debug_build: bool) -> bool {
    env_dev || debug_build
}

/// The app-dir name to resolve under. Under the dev profile (see
/// [`is_dev_profile`]) every ani-gui-owned directory — config, cache
/// (incl. `metadata.sqlite`), logs, state — resolves under
/// `ani-gui-dev` instead of `ani-gui`. That keeps a dev / smoke-test
/// build from reading or migrating the installed app's data: the
/// installed binary would otherwise be handed a DB a newer dev build
/// had already migrated forward and refuse to open it.
///
/// Nothing is left outside that relocation: the history moved under
/// the GUI's own state dir when the CLI re-keyed its own.
fn app_name() -> &'static str {
    let env_dev = std::env::var_os("ANI_GUI_DEV").is_some_and(|v| !v.is_empty());
    if is_dev_profile(env_dev, cfg!(debug_assertions)) {
        APP_DEV
    } else {
        APP
    }
}

/// Project directory bundle for ani-gui (dev-aware, see [`app_name`]).
fn project_dirs() -> Option<ProjectDirs> {
    ProjectDirs::from(QUALIFIER, ORG, app_name())
}

/// `$XDG_CONFIG_HOME/ani-gui/config.toml` (or platform-equivalent).
#[must_use]
pub fn config_file() -> Option<PathBuf> {
    if let Some(root) = test_profile_root() {
        return Some(root.join("config").join("config.toml"));
    }
    project_dirs().map(|d| d.config_dir().join("config.toml"))
}

/// `$XDG_CONFIG_HOME/ani-gui/flag-overrides.json` (or
/// platform-equivalent), beside `config.toml`: the Debug page's flag
/// overrides, in a build that has them (see `crate::flags::overrides`);
/// a release has neither the module nor this path.
#[cfg(feature = "flag-overrides")]
#[must_use]
pub fn flag_overrides() -> Option<PathBuf> {
    config_file().map(|f| f.with_file_name("flag-overrides.json"))
}

/// `$XDG_CACHE_HOME/ani-gui/`.
#[must_use]
pub fn cache_dir() -> Option<PathBuf> {
    if let Some(root) = test_profile_root() {
        return Some(root.join("cache"));
    }
    project_dirs().map(|d| d.cache_dir().to_path_buf())
}

/// `$XDG_CACHE_HOME/ani-gui/images/` — backing store for the image cache
/// the `/api/image` route serves.
#[must_use]
pub fn image_cache_dir() -> Option<PathBuf> {
    cache_dir().map(|d| d.join("images"))
}

/// `$XDG_CACHE_HOME/ani-gui/remote-flags.json` — the last good remote
/// flags file and when it was fetched (see `crate::flags::cache`).
#[must_use]
pub fn flags_cache() -> Option<PathBuf> {
    cache_dir().map(|d| d.join("remote-flags.json"))
}

/// `$XDG_CACHE_HOME/ani-gui/metadata.sqlite` — SQLite metadata cache.
#[must_use]
pub fn metadata_db() -> Option<PathBuf> {
    cache_dir().map(|d| d.join("metadata.sqlite"))
}

/// `$XDG_DATA_HOME/ani-gui/logs/`.
#[must_use]
pub fn logs_dir() -> Option<PathBuf> {
    if let Some(root) = test_profile_root() {
        return Some(root.join("data").join("logs"));
    }
    project_dirs().map(|d| d.data_dir().join("logs"))
}

/// `$XDG_STATE_HOME/ani-gui/` on Linux. On Windows / macOS, falls
/// back to the platform-appropriate local-state directory via
/// [`directories_next`] (`%LOCALAPPDATA%\thirdmovement\ani-gui`,
/// `~/Library/Application Support/net.thirdmovement.ani-gui`).
///
/// Holds machine-state files that aren't quite cache (regenerable)
/// and aren't quite config (user-edited): the watch history and the
/// account tokens.
#[must_use]
pub fn state_dir() -> Option<PathBuf> {
    if let Some(root) = test_profile_root() {
        return Some(root.join("state"));
    }
    if let Ok(state) = std::env::var("XDG_STATE_HOME") {
        if !state.is_empty() {
            return Some(PathBuf::from(state).join(app_name()));
        }
    }
    // Linux defaults to ~/.local/state/<app> per the XDG Base
    // Directory Specification — directories-next 2.x doesn't expose
    // a state_dir helper, so we construct it manually. macOS /
    // Windows have no analogue for "state" specifically; fall
    // through to the platform's local-data directory via ProjectDirs
    // (`~/Library/Application Support/...`, `%LOCALAPPDATA%\...`).
    #[cfg(target_os = "linux")]
    if let Some(home) = home_dir_xplat() {
        return Some(home.join(".local").join("state").join(app_name()));
    }
    let pd = project_dirs()?;
    Some(pd.data_local_dir().to_path_buf())
}

/// The GUI's own watch-history file: `<state_dir>/history`. The
/// allanime-era GUI shared the CLI's `ani-hsts`; the 5.0 CLI re-keyed
/// its history onto provider slugs and backs the old file up on its
/// own first run, so a shared file buys no continuity in either
/// direction anymore. The GUI keeps its own — same line format the
/// reader and writer always used — and starts it empty.
#[must_use]
pub fn gui_history() -> Option<PathBuf> {
    Some(state_dir()?.join("history"))
}

/// Default destination for episode downloads. Honours
/// `XDG_DOWNLOAD_DIR` (some Linux distros export it as an env var),
/// then defers to [`directories_next::UserDirs`] which picks the
/// platform-correct default — `~/Downloads` on Linux/macOS,
/// `%USERPROFILE%\Downloads` on Windows via `SHGetKnownFolderPath`.
///
/// The path returned has `ani-gui` appended. Returns `None` only when
/// the user dirs lookup fails — in which case the renderer should
/// ask for a path explicitly.
///
/// The user can always override per-download via the folder picker
/// before confirming — this is just the *default* the picker opens at.
#[must_use]
pub fn download_dir() -> Option<PathBuf> {
    if let Some(root) = test_profile_root() {
        return Some(root.join("downloads"));
    }
    if let Ok(xdg) = std::env::var("XDG_DOWNLOAD_DIR") {
        if !xdg.is_empty() {
            return Some(PathBuf::from(xdg).join("ani-gui"));
        }
    }
    let home = home_dir_xplat()?;
    Some(home.join("Downloads").join("ani-gui"))
}

/// Serializes tests that mutate process-global env vars so they
/// don't clobber each other under cargo test's default parallelism.
/// Shared across test modules (paths, app boot) because the env is
/// one process-wide resource; the granularity is "any test that
/// touches env", which is fine for the handful of tests involved.
#[cfg(test)]
pub(crate) static TEST_ENV_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

#[cfg(test)]
#[path = "paths_test.rs"]
mod profile_root_tests;

#[cfg(test)]
mod tests {
    use super::*;

    use super::TEST_ENV_LOCK as ENV_LOCK;

    #[test]
    fn the_flags_cache_sits_in_the_cache_root() {
        let _guard = ENV_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let root = cache_dir().expect("cache dir");
        assert_eq!(flags_cache(), Some(root.join("remote-flags.json")));
    }

    /// The dev-profile policy, tested as a pure function so it's
    /// independent of *this* test binary's own (always-debug) build
    /// profile. The guarantee that matters: a release build with no
    /// env override resolves to production. A debug build (the
    /// standalone source-built backend dev flow that never sees
    /// `ANI_GUI_DEV`) defaults to dev so it can't migrate the
    /// installed app's DB.
    #[test]
    fn is_dev_profile_routes_debug_and_env_to_dev() {
        // release build, no override → production (the critical case)
        assert!(!is_dev_profile(false, false));
        // explicit override on a release build → dev
        assert!(is_dev_profile(true, false));
        // debug build (standalone dev backend, no Electron env) → dev
        assert!(is_dev_profile(false, true));
        assert!(is_dev_profile(true, true));
    }

    /// `ANI_GUI_DEV` must relocate every ani-gui-owned dir under
    /// `ani-gui-dev`, so a dev build never reads or migrates the
    /// installed app's config / cache / state / metadata.sqlite. The
    /// history moves with them, being the GUI's own file.
    #[test]
    fn dev_profile_relocates_ani_gui_owned_dirs() {
        let _guard = ENV_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let saved = std::env::var_os("ANI_GUI_DEV");

        std::env::set_var("ANI_GUI_DEV", "1");
        for p in [
            metadata_db().expect("db"),
            config_file().expect("cfg"),
            state_dir().expect("state"),
        ] {
            let s = p.to_string_lossy();
            assert!(s.contains("ani-gui-dev"), "dev profile relocates: {s}");
        }
        // The GUI's own history rides the profile like every other
        // state file — a dev run must not touch the real history.
        let hist = gui_history().expect("hist");
        assert!(
            hist.to_string_lossy().contains("ani-gui-dev"),
            "history relocates with the dev profile: {}",
            hist.to_string_lossy()
        );

        // Note: we can't assert the production (`ani-gui`) path here by
        // clearing the env — this test binary is itself a debug build,
        // so `app_name()` resolves to `ani-gui-dev` regardless of the
        // flag. The release-build → production guarantee is pinned by
        // `is_dev_profile_routes_debug_and_env_to_dev` instead.

        match saved {
            Some(v) => std::env::set_var("ANI_GUI_DEV", v),
            None => std::env::remove_var("ANI_GUI_DEV"),
        }
    }

    #[test]
    fn gui_history_lives_in_the_gui_state_dir_only() {
        let _guard = ENV_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        // Decoupled from the CLI: no CLI path segment, no
        // ANI_CLI_HIST_DIR override — the 5.0 CLI re-keyed and backs
        // up its own file, so sharing buys no continuity in either
        // direction, and the GUI's history starts (and stays) its
        // own.
        let saved = std::env::var_os("ANI_CLI_HIST_DIR");
        std::env::set_var("ANI_CLI_HIST_DIR", "/tmp/test-ani-hsts-dir");
        let p = gui_history().expect("history path resolves");
        if let Some(s) = saved {
            std::env::set_var("ANI_CLI_HIST_DIR", s);
        } else {
            std::env::remove_var("ANI_CLI_HIST_DIR");
        }
        assert_eq!(p, state_dir().expect("state").join("history"));
        assert!(!p.to_string_lossy().contains("ani-cli"));
    }

    #[test]
    fn download_dir_honors_xdg_download_dir() {
        let _guard = ENV_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let saved = std::env::var_os("XDG_DOWNLOAD_DIR");
        std::env::set_var("XDG_DOWNLOAD_DIR", "/tmp/test-xdg-downloads");
        let p = download_dir().expect("download path resolves");
        if let Some(s) = saved {
            std::env::set_var("XDG_DOWNLOAD_DIR", s);
        } else {
            std::env::remove_var("XDG_DOWNLOAD_DIR");
        }
        assert_eq!(p, PathBuf::from("/tmp/test-xdg-downloads/ani-gui"));
    }

    #[test]
    fn download_dir_falls_back_to_home_downloads_without_xdg() {
        let _guard = ENV_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let saved_xdg = std::env::var_os("XDG_DOWNLOAD_DIR");
        let saved_home = std::env::var_os("HOME");
        std::env::remove_var("XDG_DOWNLOAD_DIR");
        std::env::set_var("HOME", "/tmp/test-fake-home");
        let p = download_dir().expect("download path resolves");
        if let Some(s) = saved_xdg {
            std::env::set_var("XDG_DOWNLOAD_DIR", s);
        }
        if let Some(s) = saved_home {
            std::env::set_var("HOME", s);
        }
        assert_eq!(p, PathBuf::from("/tmp/test-fake-home/Downloads/ani-gui"));
    }

    /// `config_file` / `cache_dir` / `image_cache_dir` / `metadata_db`
    /// / `logs_dir` all derive from `project_dirs()`. We don't pin
    /// the exact host path (it depends on the platform + the dev
    /// machine's HOME); we only assert the suffix the rest of the
    /// codebase relies on.
    #[test]
    fn project_dir_derived_paths_have_expected_filenames() {
        if let Some(p) = config_file() {
            assert!(p.ends_with("config.toml"), "got {p:?}");
        }
        if let Some(p) = cache_dir() {
            assert!(p.is_absolute(), "cache_dir must be absolute: {p:?}");
        }
        if let Some(p) = image_cache_dir() {
            assert!(p.ends_with("images"), "got {p:?}");
        }
        if let Some(p) = metadata_db() {
            assert!(p.ends_with("metadata.sqlite"), "got {p:?}");
        }
        if let Some(p) = logs_dir() {
            assert!(p.ends_with("logs"), "got {p:?}");
        }
    }

    /// Empty XDG_DOWNLOAD_DIR is treated as unset — without this
    /// guard, a misconfigured env (some Linux distros export
    /// `XDG_DOWNLOAD_DIR=`) would resolve to `/ani-gui`.
    #[test]
    fn download_dir_treats_empty_xdg_as_unset() {
        let _guard = ENV_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let saved_xdg = std::env::var_os("XDG_DOWNLOAD_DIR");
        let saved_home = std::env::var_os("HOME");
        std::env::set_var("XDG_DOWNLOAD_DIR", "");
        std::env::set_var("HOME", "/tmp/test-fake-home");
        let p = download_dir().expect("download path resolves");
        if let Some(s) = saved_xdg {
            std::env::set_var("XDG_DOWNLOAD_DIR", s);
        } else {
            std::env::remove_var("XDG_DOWNLOAD_DIR");
        }
        if let Some(s) = saved_home {
            std::env::set_var("HOME", s);
        }
        assert_eq!(p, PathBuf::from("/tmp/test-fake-home/Downloads/ani-gui"));
    }

    /// Unix-only: removing `$HOME` is the "no home dir" trigger on
    /// Linux/macOS. On Windows the same test would still resolve via
    /// `%USERPROFILE%` (we deliberately fall through to it in
    /// home_dir_xplat), so the assertion doesn't apply there.
    #[cfg(unix)]
    #[test]
    fn download_dir_returns_none_when_no_home_no_xdg() {
        let _guard = ENV_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let saved_xdg = std::env::var_os("XDG_DOWNLOAD_DIR");
        let saved_home = std::env::var_os("HOME");
        std::env::remove_var("XDG_DOWNLOAD_DIR");
        std::env::remove_var("HOME");
        let p = download_dir();
        if let Some(s) = saved_xdg {
            std::env::set_var("XDG_DOWNLOAD_DIR", s);
        }
        if let Some(s) = saved_home {
            std::env::set_var("HOME", s);
        }
        assert!(p.is_none(), "expected None without HOME/XDG, got {p:?}");
    }
}
