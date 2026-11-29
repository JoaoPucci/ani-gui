//! The pick checked by the provider's word on the show's id
//! ([`Provider::vouches_for`]) in the genre screen's place — split from
//! `play_native_genre` so each file stays inside the complexity
//! ratchet's per-file bar.

use crate::error::Result;
use crate::scraper::provider::{Provider, Vouch};

use super::play_native::PickedShow;
use super::play_native_genre::{refused_by_page, GenreRefusals};

/// Whether a listing `picked` would serve — its hit, then each
/// version's — is one the provider does not vouch for, each such
/// listing joining `gate.excluded` so the pick is made again without
/// it, as the genre screen leaves a refused listing out: one filed
/// under another id is another show; one that names no id may be the
/// show, so the pool's miss is no clean one (`gate.unread`).
///
/// A stitched pick's later parts are not held to the id: MyAnimeList
/// can file each cour of a split season as an entry of its own where
/// Kitsu files one, so a later part can name another id than the show's
/// and still be the show's. Its own page decides it instead, as the genre screen decided every part
/// before the id check ([`refused_by_page`]).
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
    // A stitched pick's lead serves its own episodes, not the merge.
    let lead = picked.parts.first().map_or(
        (&picked.hit, picked.episodes.as_slice()),
        |(hit, episodes)| (hit, episodes.as_slice()),
    );
    let served = std::iter::once(lead).chain(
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
    for (hit, _) in picked.parts.iter().skip(1) {
        refused |= refused_by_page(client, hit, gate).await?;
    }
    Ok(refused)
}
