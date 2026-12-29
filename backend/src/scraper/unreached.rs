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

/// Whether a curl child that exited with `code`, having written
/// `stderr`, failed before it reached the host it was asked for.
#[must_use]
pub(crate) fn never_reached(code: Option<i32>, stderr: &str) -> bool {
    // Nothing is read as never reached yet.
    let _ = (code, stderr);
    false
}

#[cfg(test)]
#[path = "unreached_test.rs"]
mod tests;

#[cfg(test)]
#[path = "unreached_prop_test.rs"]
mod prop_tests;
