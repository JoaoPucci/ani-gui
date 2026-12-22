//! ani-gui — desktop anime app with a native stream resolver.
//!
//! This crate is the headless backend of the Electron application. It does
//! three things on the user's machine:
//!
//! 1. Scrapes the streaming provider natively for search results,
//!    episode lists, and resolved stream URLs.
//! 2. Runs a localhost HTTP server that mounts (a) a streaming proxy which
//!    injects `Referer:` and rewrites m3u8 manifests so the embedded
//!    `<video>` + `hls.js` player can fetch segments without CORS pain,
//!    and (b) the API the renderer talks to via plain `fetch()`.
//! 3. Talks to Kitsu (and eventually AniList) for metadata, caches results
//!    in SQLite + images on disk, and keeps its own watch-history file.
//!
//! Every listening socket is bound to `127.0.0.1`. The Electron renderer
//! discovers the kernel-assigned port from the `ani-gui-backend` binary's
//! stdout handshake and talks to the API + proxy from there.

#![forbid(unsafe_code)]
#![warn(missing_docs, rust_2018_idioms)]

/// The log filter the backend runs under when `RUST_LOG` is unset: what
/// "the app's default log" keeps.
pub const DEFAULT_LOG_FILTER: &str = "ani_gui=info";

pub mod account;
pub mod api;
pub mod app;
pub mod cache;
pub mod commands;
pub mod config;
#[cfg(test)]
#[path = "default_log_test.rs"]
pub(crate) mod default_log;
pub mod error;
pub mod flags;
pub mod foundation;
#[cfg(test)]
#[path = "held_test.rs"]
pub(crate) mod held;
pub mod hero;
pub mod history;
pub mod i18n;
pub mod kept_file;
pub(crate) mod kept_file_link;
pub mod kitsu_id;
pub mod lanes;
pub mod legacy_script;
pub mod logging;
pub mod meta;
pub mod offer;
#[cfg(test)]
#[path = "offline_test.rs"]
pub(crate) mod offline;
pub mod onboarding;
pub mod parent_watch;
pub mod provider_set;
pub mod proxy;
pub mod renderer_origin;
pub mod retired_provider;
pub mod retired_provider_plan;
pub mod scraper;
#[cfg(test)]
#[path = "scratch_test.rs"]
pub(crate) mod scratch;
pub mod shutdown;
pub mod sources;
pub mod spawn;
#[cfg(all(test, unix))]
#[path = "stub_file_test.rs"]
pub(crate) mod stub_file;
pub mod watch_order;
pub mod whole_file;
#[cfg(test)]
#[path = "whole_file_cases_test.rs"]
pub(crate) mod whole_file_cases;

#[cfg(test)]
#[path = "unreachable_cases_test.rs"]
pub(crate) mod unreachable_cases;

pub use error::{AniError, Result};

/// Library version, sourced from Cargo.toml.
pub const VERSION: &str = env!("CARGO_PKG_VERSION");

/// Append a `-dev` marker to a version when running the dev profile, so
/// every surface that shows the version (renderer chip + the
/// diagnostics page) marks a dev build distinctly from an installed
/// release. Pure for testability; see [`display_version`].
fn version_with_dev(version: &str, is_dev: bool) -> String {
    if is_dev {
        format!("{version}-dev")
    } else {
        version.to_string()
    }
}

/// The version string for display surfaces, with `-dev` appended for
/// dev builds — the backend counterpart to the renderer's
/// `versionLabel`. A build is "dev" when it's a debug build (every
/// source-built backend, incl. the standalone dev flow) or `ANI_GUI_DEV`
/// is set, mirroring the data-dir profile in [`config::paths`] so the
/// diagnostics version and the cache dir always agree on dev-vs-release.
#[must_use]
pub fn display_version() -> String {
    let env_dev = std::env::var_os("ANI_GUI_DEV").is_some_and(|v| !v.is_empty());
    version_with_dev(VERSION, env_dev || cfg!(debug_assertions))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn version_with_dev_appends_suffix_only_in_dev() {
        assert_eq!(version_with_dev("0.9.0", true), "0.9.0-dev");
        assert_eq!(version_with_dev("0.9.0", false), "0.9.0");
    }

    #[test]
    fn version_string_looks_like_semver() {
        // env!() produces a `&'static str`; clippy is right that
        // is_empty() on a const is silly. The check that matters is shape.
        let parts: Vec<&str> = VERSION.split('.').collect();
        assert!(
            parts.len() >= 2,
            "CARGO_PKG_VERSION should be semver-shaped: {VERSION}"
        );
    }
}
