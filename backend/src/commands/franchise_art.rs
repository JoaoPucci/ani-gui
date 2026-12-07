//! The artwork the franchise page's banner is picked from: that of the
//! show the page is named for, as a show's own page holds it — Kitsu's
//! cover and poster in every size, and AniList's banner where the app
//! has one.
//!
//! Nothing here asks the network. The artwork is what the app already
//! holds, best first:
//!
//! 1. the show's detail, where the walk read it (the page's own show)
//!    or a visit to the show's page stored it. It is the artwork that
//!    page draws from, the banner its read found included;
//! 2. else what the listing that relates the show carries of it;
//! 3. else the one cover and one poster the entry keeps.
//!
//! AniList's banner comes with the detail, or from the trending feed's
//! memo (`anilist_banner_memo`), as the show's page attaches it. A show
//! with no detail and no Kitsu cover also takes what a Continue strip's
//! warm found, in the cover's place, as the detail read would store it.
//! The warm's answer is read and left: the detail read takes it once.
//!
//! So a show Kitsu has no cover for, that no listing and no warm
//! brought a banner for and whose page was never opened, has no banner
//! here until that page is: the page's banner is then picked from the
//! poster, which the picker draws blurred rather than cropped.

use crate::app::AppState;
use crate::cache::meta_cache_get;
use crate::commands::anilist_banner_memo;
use crate::commands::franchise::ReadArt;
use crate::commands::kitsu_warm::warm_signed_image_urls;
use crate::meta::kitsu::{Artwork, KitsuAnimeRef, KitsuCoverImage};
use crate::watch_order::WatchEntry;

/// What the app holds of one show's artwork.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Known {
    /// From the show's detail, in hand or stored.
    pub detail: Option<Artwork>,
    /// From the listing that relates the show.
    pub listed: Option<Artwork>,
    /// From the entry alone: its one cover, its one poster.
    pub entry: Artwork,
    /// The banner the trending feed remembered for the show.
    pub remembered: Option<String>,
    /// The banner a Continue strip's warm found for the show.
    pub warmed: Option<String>,
}

/// The artwork a hero banner is picked from, out of what is known.
#[must_use]
pub fn hero_art(known: Known) -> Artwork {
    let detailed = known.detail.is_some();
    let mut art = known.detail.or(known.listed).unwrap_or(known.entry);
    art.anilist_banner = art.anilist_banner.or(known.remembered);
    if !detailed && art.cover_image.is_none() {
        if let Some(banner) = art.anilist_banner.clone().or(known.warmed) {
            art.anilist_banner = Some(banner.clone());
            art.cover_image = Some(KitsuCoverImage::of_banner(banner));
        }
    }
    art
}

/// Whether the franchise page reads the show's detail for its banner.
/// Not yet: the page draws from what is held.
#[must_use]
pub fn wants_detail(_known: &Known) -> bool {
    false
}

/// The artwork of a show's stored detail, where one is stored and
/// still served.
fn stored_detail(state: &AppState, id: &str) -> Option<Artwork> {
    let key = crate::commands::kitsu::anime_detail_key(id);
    let body = meta_cache_get(&state.cache_pool, &key).ok().flatten()?;
    let detail: KitsuAnimeRef = serde_json::from_str(&body).ok()?;
    Some(Artwork::of_detail(&detail))
}

/// The artwork the franchise page's banner is picked from: `lead`'s,
/// out of what the walk's reads carried (`read`) and what the app has
/// stored. A presigned link among it is warmed here as a read of the
/// row it came from warms it: the stored detail is read straight from
/// the cache, past the detail read that would. A link whose bytes are
/// kept asks the host for nothing. One whose bytes are not (the fetch
/// failed when its row was written, or the bytes were pruned since) is
/// asked for now, which the host answers only while the signature holds.
#[must_use]
pub fn lead_art(state: &AppState, read: &ReadArt, lead: &WatchEntry) -> Artwork {
    let pool = &state.cache_pool;
    let art = hero_art(Known {
        detail: read
            .details
            .get(&lead.id)
            .cloned()
            .or_else(|| stored_detail(state, &lead.id)),
        listed: read.listed.get(&lead.id).cloned(),
        entry: Artwork::of_entry(lead),
        remembered: anilist_banner_memo::remembered(pool, &lead.id),
        warmed: anilist_banner_memo::warmed(pool, &lead.id).flatten(),
    });
    if let Ok(body) = serde_json::to_string(&art) {
        warm_signed_image_urls(state, &body);
    }
    art
}

#[cfg(test)]
#[path = "franchise_art_test.rs"]
mod tests;
