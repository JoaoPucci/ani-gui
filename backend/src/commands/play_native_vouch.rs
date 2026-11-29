//! A title pick checked by the provider's word on the show's id
//! ([`Provider::vouches_for`]) before the walk takes it — split from
//! the walks so each file stays inside the complexity ratchet's
//! per-file bar.

use crate::error::AniError;
use crate::scraper::provider::Provider;

use super::play_native::PickedShow;

/// What the check made of a pick.
pub(super) enum Vouched {
    /// The provider names the show's id for it, or checks nothing.
    Yes,
    /// It names another, or none: not the show. The pool's pick is
    /// refused, as a pool refused on its names is, and the walk moves
    /// to the next alias.
    Refused,
    /// A block or the gate's refusal: the walk ends on it.
    Stop(AniError),
    /// The read failed in transit: the walk notes it and moves on.
    Transient(AniError),
}

/// Check `picked` ([`Vouched`]).
pub(super) async fn vouch<P: Provider + ?Sized>(client: &P, picked: &PickedShow) -> Vouched {
    match client.vouches_for(&picked.hit.slug, &picked.episodes).await {
        Ok(true) => Vouched::Yes,
        Ok(false) => Vouched::Refused,
        Err(e) if e.is_provider_block() || matches!(e, AniError::GateRefused) => Vouched::Stop(e),
        Err(e) => Vouched::Transient(e),
    }
}
