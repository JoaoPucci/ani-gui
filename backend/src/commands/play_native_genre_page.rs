//! The listings a pick would serve, each refused by its own entry
//! page — split from `play_native_genre.rs` so each file stays inside
//! the complexity ratchet's per-file bar.

use crate::error::Result;
use crate::scraper::provider::Provider;

use super::super::play_native::PickedShow;
use super::super::play_native_year::{genre_of, Genre};
use super::GenreRefusals;

/// Whether a listing `picked` would serve — its hit, then each
/// version's — is one its own page refuses: filed under Hentai or rated
/// Rx, or listing no genre and no rating on the site's scale, which sets
/// `gate.unread`. Each one refused joins `gate.excluded`. A page that
/// answers says nothing new is read once ([`super::Memo`]); one whose genre is
/// unread is logged, since a markup change that lost both the Genres
/// row and the rating would refuse every listing.
///
/// # Errors
/// A page's provider block or transport failure, verbatim: as in the
/// year filter, probing the next page would turn one block into a
/// burst.
pub(crate) async fn refused_served<P: Provider + ?Sized>(
    client: &P,
    picked: &PickedShow,
    gate: &mut GenreRefusals,
) -> Result<bool> {
    let mut refused = false;
    let served = std::iter::once(&picked.hit).chain(picked.versions.iter().map(|v| &v.hit));
    for hit in served {
        refused |= refused_by_page(client, hit, gate).await?;
    }
    Ok(refused)
}

/// Whether `hit`'s own page refuses it — files it under the genre,
/// rates it Rx, or lists neither a genre nor a rating on the site's
/// scale — the listing then joining `gate.excluded`, as
/// [`refused_served`] leaves each one out. A listing already left out
/// is not read again.
///
/// # Errors
/// The page read's provider block or transport failure, verbatim.
pub(crate) async fn refused_by_page<P: Provider + ?Sized>(
    client: &P,
    hit: &crate::scraper::provider::BrowseHit,
    gate: &mut GenreRefusals,
) -> Result<bool> {
    if gate.excluded.contains(&hit.slug) {
        return Ok(false);
    }
    match genre_of(&client.detail_page(&hit.slug).await?) {
        Genre::Listed => return Ok(false),
        Genre::Hentai => {}
        Genre::Unread => {
            tracing::warn!(slug = %hit.slug, "pick: the entry page lists no genre and no rating on the site's scale; not taken as safe");
            gate.unread = true;
        }
    }
    gate.excluded.push(hit.slug.clone());
    Ok(true)
}
