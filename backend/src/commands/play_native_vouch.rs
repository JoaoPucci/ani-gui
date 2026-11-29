//! The pick checked by the provider's word on the show's id
//! ([`Provider::vouches_for`]) in the genre screen's place — split from
//! `play_native_genre` so each file stays inside the complexity
//! ratchet's per-file bar.

use crate::error::Result;
use crate::scraper::provider::{Provider, Vouch};

use super::play_native::PickedShow;
use super::play_native_genre::GenreRefusals;

/// Whether a listing `picked` would serve — its hit, or each part a
/// stitched pick was made of, then each version's — is one the provider does not vouch for, each such
/// listing joining `gate.excluded` so the pick is made again without
/// it, as the genre screen leaves a refused listing out: one filed
/// under another id is another show; one that names no id may be the
/// show, so the pool's miss is no clean one (`gate.unread`).
///
/// # Errors
/// A check's provider block or transport failure, verbatim, as a page
/// read's is in the genre screen.
pub(crate) async fn refused_by_id<P: Provider + ?Sized>(
    client: &P,
    picked: &PickedShow,
    gate: &mut GenreRefusals,
) -> Result<bool> {
    let mut refused = false;
    // A stitched pick serves every part it was made of, each its own
    // episodes; any other serves its hit's.
    let lead: Vec<(&crate::scraper::provider::BrowseHit, &[_])> = if picked.parts.is_empty() {
        vec![(&picked.hit, picked.episodes.as_slice())]
    } else {
        picked
            .parts
            .iter()
            .map(|(hit, episodes)| (hit, episodes.as_slice()))
            .collect()
    };
    let served = lead.into_iter().chain(
        picked
            .versions
            .iter()
            .map(|v| (&v.hit, v.episodes.as_slice())),
    );
    for (hit, episodes) in served {
        if gate.excluded.contains(&hit.slug) {
            continue;
        }
        match client.vouches_for(&hit.slug, episodes).await? {
            Vouch::Same => continue,
            Vouch::Other => {}
            Vouch::Unnamed => gate.unread = true,
        }
        gate.excluded.push(hit.slug.clone());
        refused = true;
    }
    Ok(refused)
}
