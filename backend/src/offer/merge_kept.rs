//! What sources that cannot be asked now, or did not answer, can
//! still play from what they remember, added to an answer.

use super::gathered::ordered;
use super::{remarked, OfferedVersion, ShowOffer};
use crate::sources::KeptPlayable;

/// `offer`, with what `kept` says sources that cannot be asked, or did
/// not answer, can still play from what they remember:
///
/// - every extra kept is offered, with those offered already, each
///   once and in the order extras are offered in, and an answer that
///   had nothing to play can then be played;
/// - every copy kept is offered after those offered already, each
///   address once, and only by an answer that can be played: a copy
///   is a way to play the show, not something of it to play.
///
/// Nothing kept is no change, its mark included.
#[must_use]
pub fn with_kept(mut offer: ShowOffer, kept: &[KeptPlayable]) -> ShowOffer {
    let before = offer.clone();
    let extras: Vec<&String> = kept.iter().flat_map(|k| &k.extras).collect();
    if !extras.is_empty() {
        offer.extra_episodes = ordered(offer.extra_episodes.iter().chain(extras));
        offer.available = true;
        offer.unsettled = None;
    }
    if offer.available {
        for version in kept.iter().flat_map(|k| &k.versions) {
            if !offer.versions.iter().any(|v| v.show_key == version.key) {
                offer.versions.push(OfferedVersion::from(version));
            }
        }
    }
    if offer == before {
        return before;
    }
    remarked(offer)
}

#[cfg(test)]
#[path = "merge_kept_test.rs"]
mod tests;

#[cfg(test)]
#[path = "merge_kept_prop_test.rs"]
mod prop_tests;
