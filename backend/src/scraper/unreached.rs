//! A failed transfer that never reached its host, told apart from one
//! that failed after the host had the request.
//!
//! The impersonating transport ([`super::fetch`]) reports a failed
//! curl child as [`crate::error::AniError::Network`], a lookup apart
//! ([`super::dns_failure`]), whichever side of the connection it
//! failed on. The walks of a show's names need the side:
//! a site that could not be reached for one name cannot be reached for
//! the next either, and asking it again is a request that cannot
//! answer, where a host that dropped one response may answer the next
//! ([`crate::commands::play_native_walk`]).
//!
//! curl says which side in its exit code, and for a timeout or a failed
//! receive in the error line it writes on stderr. The builds the
//! packages stage — the wrappers and the bare impersonate build on
//! Linux, the bare build on Windows — come from one curl-impersonate
//! release (v2.0.0), which `curl -V` reports as curl 8.21 on Linux,
//! and answer alike. A plain curl found on PATH may be older, and says some of
//! these another way: a proxy refusing the tunnel is exit 7 on the
//! staged builds, and exit 56 with its own line on older ones (7.88
//! and 8.5 among them), which is read too.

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
/// mostly an answer cut off, and on older curls also a proxy that
/// refused the tunnel, which its error line says.
pub const CURLE_RECV_ERROR: i32 = 56;

/// curl's exit code for this machine's client certificate failing to
/// load (`CURLE_SSL_CERTPROBLEM`): no request leaves.
pub const CURLE_SSL_CERTPROBLEM: i32 = 58;

/// curl's exit code for a cipher list this machine's curl could not
/// use (`CURLE_SSL_CIPHER`): the transport passes one, and no
/// handshake starts without it.
pub const CURLE_SSL_CIPHER: i32 = 59;

/// curl's exit code for a host certificate it did not trust
/// (`CURLE_PEER_FAILED_VERIFICATION`): the handshake ended there,
/// before the request was sent.
pub const CURLE_PEER_FAILED_VERIFICATION: i32 = 60;

/// curl's exit code for this machine's CA file failing to load
/// (`CURLE_SSL_CACERT_BADFILE`): no host can be verified, so no
/// request leaves.
pub const CURLE_SSL_CACERT_BADFILE: i32 = 77;

/// curl's exit code for a proxy handshake that failed (`CURLE_PROXY`).
pub const CURLE_PROXY: i32 = 97;

/// What curl writes for a timeout that fell before the request was
/// sent: the connection itself (curl 8 writes the first, the second
/// where its connect phase timed out on a try), the lookup, the TLS
/// handshake, or the proxy's tunnel.
const CONNECT_PHASE_TIMEOUTS: &[&str] = &[
    "Connection timed out after",
    "Failed to connect to",
    "Resolving timed out after",
    "SSL connection timeout",
    "Proxy CONNECT aborted due to timeout",
];

/// What older curls write, with [`CURLE_RECV_ERROR`], for a proxy that
/// refused the tunnel: "CONNECT tunnel failed, response 403" (7.88,
/// 8.5), and in the oldest builds "Received HTTP code 403 from proxy
/// after CONNECT". The staged builds say it with
/// [`CURLE_COULDNT_CONNECT`].
const PROXY_REFUSED_TUNNEL: &[&str] = &["CONNECT tunnel failed", "from proxy after CONNECT"];

/// Whether a curl child that exited with `code`, having written
/// `stderr`, failed before it reached the host it was asked for.
///
/// - Never reached: a name that did not resolve, the host's or the
///   proxy's; a connection or tunnel not made; a TLS handshake cut,
///   refused or ended on a certificate not trusted; this machine's
///   client certificate, CA file or cipher list failing to load; a
///   proxy handshake that failed; a timeout whose line says the
///   connection, the lookup, the handshake or the tunnel was not made;
///   and an earlier curl's proxy refusing the tunnel.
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
            | CURLE_SSL_CERTPROBLEM
            | CURLE_SSL_CIPHER
            | CURLE_PEER_FAILED_VERIFICATION
            | CURLE_SSL_CACERT_BADFILE
            | CURLE_PROXY,
        ) => true,
        Some(CURLE_OPERATION_TIMEDOUT) => CONNECT_PHASE_TIMEOUTS
            .iter()
            .any(|lead| stderr.contains(lead)),
        Some(CURLE_RECV_ERROR) => PROXY_REFUSED_TUNNEL
            .iter()
            .any(|lead| stderr.contains(lead)),
        _ => false,
    }
}

#[cfg(test)]
#[path = "unreached_test.rs"]
mod tests;

#[cfg(test)]
#[path = "unreached_prop_test.rs"]
mod prop_tests;
