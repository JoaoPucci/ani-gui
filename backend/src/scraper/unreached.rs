//! A failed transfer that never reached its host, told apart from one
//! that failed after the host had the request.
//!
//! The impersonating transport ([`super::fetch`]) reports every failed
//! transfer but a lookup ([`super::dns_failure`]) as
//! [`crate::error::AniError::Network`], whichever side of the
//! connection it failed on. The walks of a show's names need the side:
//! a site that could not be reached for one name cannot be reached for
//! the next either, and asking it again is a request that cannot
//! answer, where a host that dropped one response may answer the next
//! ([`crate::commands::play_native_walk`]).
//!
//! curl says which side in its exit code, and for a timeout in the
//! error line it writes on stderr. They are the same on every build
//! the packages stage — the wrappers and the bare impersonate build on
//! Linux, the bare build on Windows, plain curl on either — since they
//! are all curl underneath.

use super::dns_failure::{CURLE_COULDNT_RESOLVE_HOST, CURLE_COULDNT_RESOLVE_PROXY};

/// curl's exit code for a connection not made
/// (`CURLE_COULDNT_CONNECT`): the host or the proxy refused it, no
/// route led to it, or the proxy refused the tunnel to the host
/// ("CONNECT tunnel failed, response 403").
pub const CURLE_COULDNT_CONNECT: i32 = 7;

/// curl's exit code for a timeout (`CURLE_OPERATION_TIMEDOUT`),
/// whichever phase of the transfer it fell in: its error line says.
pub const CURLE_OPERATION_TIMEDOUT: i32 = 28;

/// curl's exit code for a TLS handshake that failed
/// (`CURLE_SSL_CONNECT_ERROR`): cut or refused before the request was
/// sent, as a filter on the host's name cuts it.
pub const CURLE_SSL_CONNECT_ERROR: i32 = 35;

/// curl's exit code for a receive that failed (`CURLE_RECV_ERROR`):
/// mostly an answer cut off, and in earlier builds also a proxy that
/// refused the tunnel, which its error line says.
pub const CURLE_RECV_ERROR: i32 = 56;

/// curl's exit code for a host certificate it did not trust
/// (`CURLE_PEER_FAILED_VERIFICATION`): the handshake ended there,
/// before the request was sent.
pub const CURLE_PEER_FAILED_VERIFICATION: i32 = 60;

/// curl's exit code for a proxy handshake that failed (`CURLE_PROXY`).
pub const CURLE_PROXY: i32 = 97;

/// What curl writes for a timeout that fell before the connection was
/// made: the connection itself (curl 8 writes the first, the second
/// where its connect phase timed out on a try), or the lookup.
const CONNECT_PHASE_TIMEOUTS: &[&str] = &[
    "Connection timed out after",
    "Failed to connect to",
    "Resolving timed out after",
];

/// What an earlier curl writes, with [`CURLE_RECV_ERROR`], for a proxy
/// that refused the tunnel ("Received HTTP code 403 from proxy after
/// CONNECT"); later builds say it with [`CURLE_COULDNT_CONNECT`].
const PROXY_REFUSED_TUNNEL: &str = "from proxy after CONNECT";

/// Whether a curl child that exited with `code`, having written
/// `stderr`, failed before it reached the host it was asked for.
///
/// - Never reached: a name that did not resolve, the host's or the
///   proxy's; a connection or tunnel not made; a TLS handshake cut,
///   refused or ended on a certificate not trusted; a proxy handshake
///   that failed; a timeout whose line says the connection or the
///   lookup was not made; and an earlier curl's proxy refusing the
///   tunnel.
/// - Reached, or not said: every other code — an answer cut off,
///   ended short or closed without a word, a timeout with the request
///   sent, a redirect too many — and a child that ended with no code.
///   The line never makes such a failure one before the connection.
#[must_use]
pub(crate) fn never_reached(code: Option<i32>, stderr: &str) -> bool {
    match code {
        Some(
            CURLE_COULDNT_RESOLVE_PROXY
            | CURLE_COULDNT_RESOLVE_HOST
            | CURLE_COULDNT_CONNECT
            | CURLE_SSL_CONNECT_ERROR
            | CURLE_PEER_FAILED_VERIFICATION
            | CURLE_PROXY,
        ) => true,
        Some(CURLE_OPERATION_TIMEDOUT) => CONNECT_PHASE_TIMEOUTS
            .iter()
            .any(|lead| stderr.contains(lead)),
        Some(CURLE_RECV_ERROR) => stderr.contains(PROXY_REFUSED_TUNNEL),
        _ => false,
    }
}

#[cfg(test)]
#[path = "unreached_test.rs"]
mod tests;

#[cfg(test)]
#[path = "unreached_prop_test.rs"]
mod prop_tests;
