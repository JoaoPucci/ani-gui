//! Feature tips after an update: the registry of tips each release
//! declares, the install's record of which it has seen, and the rules
//! that decide which are offered and pending.
//!
//! The pieces:
//!
//! - [`decl`] — the registry (`tips.json`) and the rules it holds to;
//! - [`release`] — the release numbers the tips' windows count in;
//! - [`eligibility`] — the pure rules: a tip's window, offered,
//!   pending, and what a launch adds to the record;
//! - [`state`] — the record on disk, and the launch's first-ever
//!   detection;
//! - [`view`] — what the routes send.
//!
//! The backend decides which tips are pending and records them seen
//! (`GET /api/onboarding`, in `crate::api`). When a pending tip shows,
//! and its words, are the renderer's: only ids, kinds, pages and places
//! cross.

pub mod decl;
pub mod eligibility;
pub mod release;
mod rules;
mod rules_shape;
pub mod state;
pub mod view;

use release::Release;

/// A test run's stand-in for the running release, so the end-to-end
/// suite can open a tip's window on a build whose own number is
/// outside it: honoured only in a test run (`ANI_GUI_UNATTENDED=1`)
/// of a backend built with the `test-run-key` feature, which no release
/// has.
pub const TEST_VERSION_ENV: &str = "ANI_GUI_TEST_ONBOARDING_VERSION";

/// A test run's stand-in for the shipped registry: the path of a
/// registry file (tests/fixtures/onboarding), so the end-to-end suite
/// can drive a tool no shipped tip uses. Honoured, like
/// [`TEST_VERSION_ENV`], only in a test run of a `test-run-key` build.
pub const TEST_REGISTRY_ENV: &str = "ANI_GUI_TEST_ONBOARDING_REGISTRY";

/// The tips this process reads: the shipped registry, or a test run's
/// stand-in. A stand-in that cannot be read or breaks the registry's
/// rules stops the test run, which would otherwise test something else.
#[must_use]
pub fn running_registry() -> &'static [decl::TipDecl] {
    #[cfg(feature = "test-run-key")]
    {
        static STAND_IN: std::sync::OnceLock<Option<Vec<decl::TipDecl>>> =
            std::sync::OnceLock::new();
        let stand_in = STAND_IN.get_or_init(|| {
            let unattended = std::env::var_os(crate::flags::launch::UNATTENDED_ENV);
            let path = std::env::var_os(TEST_REGISTRY_ENV);
            test_run_registry(unattended.as_deref(), path.as_deref())
                .map(|read| read.unwrap_or_else(|e| panic!("{TEST_REGISTRY_ENV}: {e}")))
        });
        if let Some(tips) = stand_in {
            return tips;
        }
    }
    &decl::TIPS
}

/// The registry a test run names, read and checked, if this is a test
/// run and it names one.
#[cfg(feature = "test-run-key")]
fn test_run_registry(
    unattended: Option<&std::ffi::OsStr>,
    path: Option<&std::ffi::OsStr>,
) -> Option<Result<Vec<decl::TipDecl>, String>> {
    if unattended != Some(std::ffi::OsStr::new("1")) {
        return None;
    }
    let path = std::path::Path::new(path?);
    let read = || -> Result<Vec<decl::TipDecl>, String> {
        let raw = std::fs::read_to_string(path).map_err(|e| e.to_string())?;
        let tips: Vec<decl::TipDecl> = serde_json::from_str(&raw).map_err(|e| e.to_string())?;
        decl::validate(&tips, crate::flags::DECLARED)?;
        Ok(tips)
    };
    Some(read().map_err(|e| format!("{}: {e}", path.display())))
}

/// The release the tips' windows are counted at for this process.
#[must_use]
pub fn running_version() -> Release {
    #[cfg(feature = "test-run-key")]
    {
        let unattended = std::env::var_os(crate::flags::launch::UNATTENDED_ENV);
        let stand_in = std::env::var(TEST_VERSION_ENV).ok();
        if let Some(r) = test_run_version(unattended.as_deref(), stand_in.as_deref()) {
            return r;
        }
    }
    built_version()
}

/// The build's own release number.
#[must_use]
pub fn built_version() -> Release {
    Release::parse(crate::VERSION).expect("CARGO_PKG_VERSION is a release number")
}

/// The stand-in a test run names, if this is a test run and it names a
/// release.
#[cfg(feature = "test-run-key")]
fn test_run_version(
    unattended: Option<&std::ffi::OsStr>,
    stand_in: Option<&str>,
) -> Option<Release> {
    if unattended != Some(std::ffi::OsStr::new("1")) {
        return None;
    }
    stand_in.and_then(Release::parse)
}

#[cfg(test)]
mod tests {
    #[test]
    fn the_build_counts_at_its_own_release() {
        assert_eq!(super::built_version().to_string(), crate::VERSION);
    }
}

#[cfg(all(test, feature = "test-run-key"))]
#[path = "version_test.rs"]
mod version_tests;

#[cfg(all(test, feature = "test-run-key"))]
#[path = "registry_test.rs"]
mod registry_tests;
