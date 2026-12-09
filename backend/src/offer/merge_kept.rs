//! What sources that cannot be asked now can still play from what they
//! remember, added to an answer.

use super::ShowOffer;
use crate::sources::KeptPlayable;

/// `offer`, with what `kept` says sources that cannot be asked can
/// still play from what they remember. Not written yet.
#[must_use]
pub fn with_kept(offer: ShowOffer, kept: &[KeptPlayable]) -> ShowOffer {
    let _ = kept;
    offer
}

#[cfg(test)]
#[path = "merge_kept_test.rs"]
mod tests;

#[cfg(test)]
#[path = "merge_kept_prop_test.rs"]
mod prop_tests;
