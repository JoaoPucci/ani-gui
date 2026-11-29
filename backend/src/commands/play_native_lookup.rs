//! A pick's transport verdict, named for the lookup that failed.
//!
//! When the listing probes of a pool die in transport, the pick's
//! verdicts (`play_native_dead_listings`, `play_native_title_verdict`,
//! the rescue and winner guards in `play_native_titled`) stand in a
//! bare [`AniError::Network`] for whichever probes died. One of them
//! may have died on a host whose name did not resolve, the one failure
//! whose advice, the user's DNS or VPN settings, needs the host. This
//! puts that lookup back in the bare verdict's place, around the pick
//! itself ([`pick_over`]), which keeps the pick's own file inside the
//! complexity bar.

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

/// `picked`, its error named for `lookup` ([`named_for_lookup`]).
pub(super) fn naming_lookup<T>(
    picked: crate::error::Result<T>,
    lookup: Option<AniError>,
) -> crate::error::Result<T> {
    picked.map_err(|e| named_for_lookup(e, lookup))
}

/// Keep `failure` in `lookup` when it is the first failed lookup a
/// probe met.
pub(super) fn note_lookup(lookup: &mut Option<AniError>, failure: &AniError) {
    if lookup.is_none() && matches!(failure, AniError::DnsFailed { .. }) {
        *lookup = Some(failure.clone());
    }
}

/// One pick over `hits`, leaving out of its bounded head every listing
/// `gate` refused, and noting in it when the year filter left out a
/// listing that could have been picked for a page that lists no genre
/// and no rating on the site's scale.
///
/// A transport verdict the pick stands in for its dead probes is named
/// for the first lookup one of them failed, when one did
/// ([`named_for_lookup`]).
#[allow(clippy::too_many_arguments)]
pub(crate) async fn pick_over<P: crate::scraper::provider::Provider + ?Sized>(
    client: &P,
    hits: &[crate::scraper::provider::BrowseHit],
    expected: Option<u32>,
    search_title: &str,
    entry_titles: &[&str],
    year: Option<u32>,
    subtype: Option<&str>,
    gate: &mut crate::commands::play_native_genre::GenreRefusals,
) -> crate::error::Result<super::play_native::PickedShow> {
    let mut lookup = None;
    let picked = super::play_native::pick_noting_lookup(
        client,
        hits,
        expected,
        search_title,
        entry_titles,
        year,
        subtype,
        gate,
        &mut lookup,
    )
    .await;
    naming_lookup(picked, lookup)
}

#[cfg(test)]
#[path = "play_native_lookup_test.rs"]
mod tests;
