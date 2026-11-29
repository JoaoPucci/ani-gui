//! A host whose name did not resolve, told apart from every other
//! transport failure on both of the transports a stream reaches its
//! hosts through: the impersonating curl the resolver spawns
//! ([`super::fetch`]) and the reqwest client the stream proxy and the
//! download's sidecar fetches send through ([`crate::proxy::upstream`]).
//!
//! The two report it differently. curl exits with
//! [`CURLE_COULDNT_RESOLVE_HOST`] and names the host on stderr — or,
//! behind a proxy whose own name did not resolve,
//! [`CURLE_COULDNT_RESOLVE_PROXY`] and the proxy's name — on every
//! build the packages stage: the wrappers and the bare impersonate
//! build on Linux, the bare build on Windows, and plain curl on
//! either. They are all curl underneath, with curl's exit codes.
//! reqwest carries the cause down its error's source chain, where
//! hyper's connector names a failed lookup `dns error`, whatever the
//! platform's resolver said; the error names only the request's URL,
//! so behind a proxy whose own name did not resolve the host it names
//! is the request's, not the proxy's.
//!
//! What each returns is the host, for [`AniError::DnsFailed`]: the
//! one failure whose advice — the user's DNS or VPN settings — needs
//! the name the lookup was for.

use crate::error::AniError;

/// curl's exit code for a host name that did not resolve
/// (`CURLE_COULDNT_RESOLVE_HOST`).
pub const CURLE_COULDNT_RESOLVE_HOST: i32 = 6;

/// curl's exit code for a proxy whose name did not resolve
/// (`CURLE_COULDNT_RESOLVE_PROXY`): a lookup failing too, for the
/// proxy's name rather than the request's host.
pub const CURLE_COULDNT_RESOLVE_PROXY: i32 = 5;

/// What curl prints ahead of the host whose name did not resolve.
const CURL_UNRESOLVED_HOST: &str = "Could not resolve host: ";

/// What curl prints ahead of the proxy whose name did not resolve.
const CURL_UNRESOLVED_PROXY: &str = "Could not resolve proxy: ";

/// The error a curl child that exited with `code` stands for: the
/// host whose name did not resolve, when that is how it failed, and
/// the transport failing otherwise.
///
/// The host is the one curl names on stderr — with redirects followed,
/// the transfer can fail on a host other than the request's — and the
/// request URL's own when curl named none. A proxy's failed lookup
/// names the proxy, and is the transport failing when curl did not
/// say which proxy it was, since the request's host is not the name
/// that failed.
pub(crate) fn curl_failure(code: Option<i32>, stderr: &str, url: &str) -> AniError {
    curl_unresolved_host(code, stderr, url)
        .map_or(AniError::Network, |host| AniError::DnsFailed { host })
}

/// The host a curl child failed to resolve, if that is how it failed.
pub(crate) fn curl_unresolved_host(code: Option<i32>, stderr: &str, url: &str) -> Option<String> {
    match code? {
        CURLE_COULDNT_RESOLVE_HOST => {
            named_on_stderr(stderr, CURL_UNRESOLVED_HOST).or_else(|| host_of(url))
        }
        CURLE_COULDNT_RESOLVE_PROXY => named_on_stderr(stderr, CURL_UNRESOLVED_PROXY),
        _ => None,
    }
}

/// The name curl's error line gives after `lead`, up to the first
/// space or `;`, since older builds append the resolver's own message
/// after a semicolon.
fn named_on_stderr(stderr: &str, lead: &str) -> Option<String> {
    let (_, rest) = stderr.split_once(lead)?;
    let host: String = rest
        .chars()
        .take_while(|c| !c.is_whitespace() && *c != ';')
        .collect();
    (!host.is_empty()).then_some(host)
}

/// The host `url` names, if it names one.
fn host_of(url: &str) -> Option<String> {
    url::Url::parse(url)
        .ok()
        .and_then(|u| u.host_str().map(str::to_string))
        .filter(|h| !h.is_empty())
}

/// What hyper's connector calls a failed lookup, at the link of a
/// reqwest error's source chain that stands for it.
const HYPER_DNS_ERROR: &str = "dns error";

/// The host a reqwest error failed to resolve, if that is how it
/// failed: the URL the error carries — the hop that failed — read
/// only when its source chain holds hyper's lookup failure.
pub(crate) fn reqwest_unresolved_host(err: &reqwest::Error) -> Option<String> {
    if !chain_has_lookup_failure(err) {
        return None;
    }
    err.url()
        .and_then(|u| u.host_str().map(str::to_string))
        .filter(|h| !h.is_empty())
}

/// The error a reqwest send failure stands for: the host whose name
/// did not resolve, or the transport failing otherwise.
pub(crate) fn reqwest_failure(err: &reqwest::Error) -> AniError {
    reqwest_unresolved_host(err).map_or(AniError::Network, |host| AniError::DnsFailed { host })
}

/// Whether any link of `err`'s source chain is a failed lookup.
pub(crate) fn chain_has_lookup_failure(err: &(dyn std::error::Error + 'static)) -> bool {
    let mut link: Option<&(dyn std::error::Error + 'static)> = Some(err);
    while let Some(e) = link {
        if e.to_string() == HYPER_DNS_ERROR {
            return true;
        }
        link = e.source();
    }
    false
}

#[cfg(test)]
#[path = "dns_failure_test.rs"]
mod tests;
