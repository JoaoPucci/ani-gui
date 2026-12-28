//! Stand-ins for the video sources' sites, for the end-to-end suite.
//!
//! The suite's packaged app is kept off the network: every request it
//! makes beyond loopback meets a proxy that refuses it. So a play with
//! the video sources switched on asks megaplay, zokoanime and hianime
//! and is refused, and no switch-on play there could succeed. A spec
//! that wants one runs a local server per site, serving the pages,
//! playlists and media it chose, and names them in
//! [`ENV`]: `megaplay=<origin>,zokoanime=<origin>,hianime=<origin>`,
//! one loopback http origin per source, every source exactly once. The
//! launch then asks megaplay's and zokoanime's pages there
//! ([`crate::sources::registry::clients::pages_for`]) and builds
//! hianime's client there
//! ([`crate::sources::registry::clients::client_for`]), for the
//! released walk and the sources alike. What any of the three is then
//! sent to — a stream, a sources endpoint, a player page on another
//! host — goes where its pages say, as from the real sites.
//!
//! What a source remembers is not stood in. A server row hianime's
//! memory keeps names a player page on megaplay's or zokoanime's own
//! host, and is played through the pages of the site whose host that
//! is ([`crate::sources::registry::memory::pages_at`]). So a check
//! offers what the memory can play as it would anywhere, and a play
//! from it is not served: zokoanime's stood-in pages take no address
//! off their own loopback host and ask nothing, and megaplay's take
//! its own host and numbered mirrors as theirs too, so its row is
//! asked of the real site, which the proxy refuses.
//!
//! Honoured only in a test run (`ANI_GUI_UNATTENDED=1`) of a backend
//! built with the `test-run-key` feature, as the onboarding registry's
//! stand-in is ([`crate::onboarding::running_registry`]). This module
//! is compiled into no other build but this crate's own tests: a
//! release is built without the feature (`tests/arch/test_run_key.sh`),
//! and the release-shaped jobs in `.github/workflows/e2e.yml` and the
//! Packages workflow search its backend for [`ENV`]'s name, Linux's and
//! Windows' alike. A test run naming stand-ins that do not read stops
//! ([`crate::sources::registry::launch_providers_of`]): it would
//! otherwise test the real sites behind the refusing proxy.

use std::ffi::OsStr;

use crate::provider_set::ProviderSet;
use crate::sources::registry::{listing_provider, SourceId, ORDER};

/// The variable a test run names its stand-ins in.
pub const ENV: &str = "ANI_GUI_TEST_VIDEO_SITES";

/// Every source's stand-in origin, in the order the sources are asked
/// in: `scheme://host:port`, with no trailing slash.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StandIns(Vec<(SourceId, String)>);

impl StandIns {
    /// The origin `id`'s site is stood in at.
    #[must_use]
    pub fn origin(&self, id: SourceId) -> Option<&str> {
        self.0
            .iter()
            .find(|(named, _)| *named == id)
            .map(|(_, origin)| origin.as_str())
    }
}

/// The stand-ins `value` names: comma-separated `<label>=<origin>`
/// pairs, a source's label as [`SourceId::label`] writes it, every
/// source exactly once, each origin a plain loopback http origin
/// ([`loopback_origin`]).
///
/// # Errors
/// What is wrong with `value`, naming the pair or the source.
pub fn parse(value: &str) -> Result<StandIns, String> {
    let mut named: Vec<(SourceId, String)> = Vec::new();
    for pair in value.split(',') {
        let pair = pair.trim();
        let (label, origin) = pair
            .split_once('=')
            .ok_or_else(|| format!("{pair:?} is not <source>=<origin>"))?;
        let label = label.trim();
        let id = SourceId::from_label(label).ok_or_else(|| format!("{label:?} names no source"))?;
        if named.iter().any(|(seen, _)| *seen == id) {
            return Err(format!("{label} is named twice"));
        }
        named.push((id, loopback_origin(origin.trim())?));
    }
    let mut ordered = Vec::with_capacity(ORDER.len());
    for id in ORDER {
        let origin = named
            .iter()
            .find(|(seen, _)| seen == id)
            .map(|(_, origin)| origin.clone())
            .ok_or_else(|| {
                format!(
                    "{} is not stood in, and would be asked at its own site",
                    id.label()
                )
            })?;
        ordered.push((*id, origin));
    }
    Ok(StandIns(ordered))
}

/// `origin` as the origin a stand-in is asked at, when it is a plain
/// http origin on this machine: scheme `http`, a loopback host
/// (`127.0.0.1`, `[::1]` or `localhost`), no user, path, query or
/// fragment beyond a trailing slash.
fn loopback_origin(origin: &str) -> Result<String, String> {
    let refused = |why: &str| Err(format!("{origin:?} {why}"));
    let Ok(url) = url::Url::parse(origin) else {
        return refused("is not an origin");
    };
    if url.scheme() != "http" {
        return refused("is not plain http");
    }
    let on_this_machine = match url.host() {
        Some(url::Host::Ipv4(ip)) => ip.is_loopback(),
        Some(url::Host::Ipv6(ip)) => ip.is_loopback(),
        Some(url::Host::Domain(name)) => name.eq_ignore_ascii_case("localhost"),
        None => false,
    };
    if !on_this_machine {
        return refused("is not on this machine");
    }
    if !url.username().is_empty()
        || url.password().is_some()
        || url.path() != "/"
        || url.query().is_some()
        || url.fragment().is_some()
    {
        return refused("carries more than an origin");
    }
    Ok(url.origin().ascii_serialization())
}

/// `set`, asking every source at its stand-in: a source asked by
/// number reads its pages there ([`ProviderSet::with_site_origin`]),
/// and one with a list of its own builds its client there
/// ([`ProviderSet::with_origin`]).
#[must_use]
pub fn pointed(set: ProviderSet, stand_ins: &StandIns) -> ProviderSet {
    stand_ins
        .0
        .iter()
        .fold(set, |set, (id, origin)| match listing_provider(*id) {
            Some(provider) => set.with_origin(provider, origin.clone()),
            None => set.with_site_origin(*id, origin.clone()),
        })
}

/// The stand-ins a test run names, read: `None` unless this is a test
/// run (`unattended` is `1`) and it names some.
#[must_use]
pub fn of_test_run(
    unattended: Option<&OsStr>,
    named: Option<&OsStr>,
) -> Option<Result<StandIns, String>> {
    if unattended != Some(OsStr::new("1")) {
        return None;
    }
    let named = named?;
    Some(
        named
            .to_str()
            .ok_or_else(|| String::from("is not UTF-8"))
            .and_then(parse),
    )
}

#[cfg(test)]
#[path = "stand_in_test.rs"]
mod tests;

#[cfg(test)]
#[path = "stand_in_prop_test.rs"]
mod prop_tests;
