//! A pick's transport verdict, named for the lookup that failed.
//!
//! When the listing probes of a pool die in transport, the pick's
//! verdicts (`play_native_dead_listings`, `play_native_title_verdict`,
//! the rescue and winner guards in `play_native_titled`) stand in a
//! bare [`AniError::Network`] for whichever probes died. One of them
//! may have died on a host whose name did not resolve, the one failure
//! whose advice, the user's DNS or VPN settings, needs the host. This
//! puts that lookup back in the bare verdict's place.

use crate::error::AniError;

/// `verdict`, or the first failed lookup a probe met (`lookup`) when
/// the verdict is the bare transport failure standing in for the
/// probes that died. Any other verdict is the pick's answer and stands.
pub(super) fn named_for_lookup(verdict: AniError, lookup: Option<AniError>) -> AniError {
    match (verdict, lookup) {
        (AniError::Network, Some(lookup)) => lookup,
        (verdict, _) => verdict,
    }
}

#[cfg(test)]
#[path = "play_native_lookup_test.rs"]
mod tests;
