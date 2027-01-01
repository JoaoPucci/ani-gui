//! A stand-in for AniList, for the end-to-end suite.
//!
//! The suite's packaged app is kept off the network: every request it
//! makes beyond loopback meets a proxy that refuses it, so nothing it
//! asks AniList is ever answered, and no spec can see in what order the
//! backend sends AniList its requests. A spec that wants to runs a
//! local server of its own and names it in [`ENV`]: one loopback http
//! origin. Every AniList GraphQL request the launch sends — the public
//! reads and the account's, paced by the one gate
//! ([`crate::meta::anilist_gate`]) — then goes there, as it would to
//! AniList's API ([`api`]). The account's sign-in pages and token
//! exchange are not stood in.
//!
//! Honoured only in a test run (`ANI_GUI_UNATTENDED=1`) of a backend
//! built with the `test-run-key` feature, as the video sites' stand-ins
//! are ([`crate::sources::registry::stand_in`]). A release is built
//! without the feature (`tests/arch/test_run_key.sh`): its launch asks
//! AniList at its own host whatever its environment names, which this
//! module's tests hold in a build without the feature
//! (`.github/workflows/rust.yml`), and the release-shaped jobs search
//! its backend for [`ENV`]'s name. A test run naming a stand-in that
//! does not read stops: it would otherwise ask AniList itself, behind
//! the refusing proxy.

use std::ffi::OsStr;

use super::ANILIST_API;

/// The variable a test run names its AniList stand-in in.
#[cfg(feature = "test-run-key")]
pub const ENV: &str = "ANI_GUI_TEST_ANILIST";

/// The endpoint AniList is asked at: the stand-in `launched` names, or
/// AniList's own API.
pub(crate) fn api_of(launched: Option<&str>) -> &str {
    launched.unwrap_or(ANILIST_API)
}

/// The endpoint this launch asks AniList at ([`api_of`] of what
/// [`launch`] read).
pub(crate) fn api() -> &'static str {
    api_of(launched())
}

/// The stand-in a launch asks AniList at: in a test run (`unattended`
/// is `1`) of a backend built with the `test-run-key` feature, the
/// loopback origin `named` gives, and `None` otherwise.
///
/// # Panics
/// In a test run of a `test-run-key` build, when `named` names a
/// stand-in that does not read.
#[must_use]
pub fn launch_of(unattended: Option<&OsStr>, named: Option<&OsStr>) -> Option<String> {
    #[cfg(feature = "test-run-key")]
    {
        if unattended != Some(OsStr::new("1")) {
            return None;
        }
        let named = named?;
        let read = named
            .to_str()
            .ok_or_else(|| String::from("is not UTF-8"))
            .and_then(crate::sources::registry::stand_in::loopback_origin);
        Some(read.unwrap_or_else(|e| panic!("{ENV}: {e}")))
    }
    #[cfg(not(feature = "test-run-key"))]
    {
        let _ = (unattended, named);
        None
    }
}

/// The stand-in [`launch`] read, once read.
#[cfg(feature = "test-run-key")]
static LAUNCHED: std::sync::OnceLock<String> = std::sync::OnceLock::new();

fn launched() -> Option<&'static str> {
    #[cfg(feature = "test-run-key")]
    return LAUNCHED.get().map(String::as_str);
    #[cfg(not(feature = "test-run-key"))]
    None
}

/// Read this launch's stand-in from its environment, once, before any
/// request is sent. Only a `test-run-key` build reads the variable.
///
/// # Panics
/// As [`launch_of`].
pub fn launch() {
    #[cfg(feature = "test-run-key")]
    {
        let unattended = std::env::var_os(crate::flags::launch::UNATTENDED_ENV);
        let named = std::env::var_os(ENV);
        if let Some(origin) = launch_of(unattended.as_deref(), named.as_deref()) {
            let _ = LAUNCHED.set(origin);
        }
    }
}

#[cfg(test)]
#[path = "anilist_stand_in_test.rs"]
mod tests;
