//! The artwork the franchise page's banner is picked from: that of the
//! show the page is named for, as a show's own page holds it — Kitsu's
//! cover and poster in every size, and AniList's banner where the app
//! has one.
//!
//! The artwork is what the app already holds, best first:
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
//! One case asks the network ([`wants_detail`]): a show with no detail
//! among those and no wide image in any of them, neither a Kitsu cover
//! nor a banner. The page would draw its poster, blurred, only because
//! the show's own page has not been opened while its detail is kept.
//! So the show's detail is read, once, by the read its own page makes
//! (`kitsu_anime_detail_page`): Kitsu's detail, and AniList's banner
//! through the ids Kitsu maps the show to. The row it stores is the one
//! the show's page reads, kept as long (a week for a finished show, a
//! day for any other), so the page opened again, and the show's page,
//! find it there, an answer of "no banner" included.
//!
//! The page's answer waits for that read no longer than
//! [`LEAD_ART_WAIT_CAP`]. The banner is decoration and the listing is
//! the page: a Kitsu or an AniList that is slow or silent must not
//! hold the listing. A read that ends inside the cap puts its banner
//! in the answer. Past the cap the answer goes out with the poster and
//! the read runs on to its end as a task of its own ([`within`]),
//! storing its row as it would have, so the next opening has the
//! banner and asks for nothing. The page on screen is not told when
//! the read ends and does not ask again because of it, and a read it
//! makes again for another reason (a history link answered while it is
//! on screen) keeps the band it drew (the frontend's
//! `watch-order/franchise-page.ts`), so a band does not swap a poster
//! for a banner once drawn.
//!
//! The read left running is the one read a viewer's opening started,
//! finishing, and it always ends: a turn at AniList's gate within a
//! second or none, the metadata client's timeout on each request, and
//! the runtime it is a task on, which goes when the app closes.
//! Nothing starts it again, and an opening made while it is out joins
//! it (the detail read's in-flight sharing, `commands::kitsu`) rather
//! than sending a second.
//!
//! A read that fails leaves the page what it held: the poster, and no
//! error. A read AniList did not answer stores no detail (the show's
//! mappings are kept on their own), so the page opened again asks
//! again, once per opening. No retry is queued: one is queued only for
//! a read whose route collects tickets for its page, a show's detail
//! and its episodes (`held_fill`), and the franchise route does not.
//! While AniList is refusing this client its gate sends it nothing
//! (`meta::anilist_gate`).

use std::future::Future;
use std::sync::Arc;
use std::time::Duration;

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

/// Whether the franchise page reads the show's detail for its banner:
/// when no detail is among what is known, and nothing known is wide, so
/// that the banner would be picked from the poster. A detail in hand is
/// that read's answer already, one with no cover included.
#[must_use]
pub fn wants_detail(known: &Known) -> bool {
    known.detail.is_none() && hero_art(known.clone()).cover_image.is_none()
}

/// The artwork of `id`'s detail, read as the show's page reads it and
/// stored as that read stores it. None when the read fails: the page
/// draws from what it held.
async fn read_detail(state: &AppState, id: &str, anilist_base: Option<&str>) -> Option<Artwork> {
    crate::commands::kitsu::kitsu_anime_detail_page_with_anilist_base(state, id, anilist_base)
        .await
        .map(|detail| Artwork::of_detail(&detail))
        .ok()
}

/// The artwork of a show's stored detail, where one is stored and
/// still served.
fn stored_detail(state: &AppState, id: &str) -> Option<Artwork> {
    let key = crate::commands::kitsu::anime_detail_key(id);
    let body = meta_cache_get(&state.cache_pool, &key).ok().flatten()?;
    let detail: KitsuAnimeRef = serde_json::from_str(&body).ok()?;
    Some(Artwork::of_detail(&detail))
}

/// How long the franchise page's answer waits for the read of its
/// lead's artwork before it goes out with the poster.
///
/// The figure starts from the second a Continue card waits for its
/// episode details before it settles on the poster
/// (`EPISODE_WAIT_CAP_MS` in the frontend's `history/card-look.ts`),
/// and the reasoning is the same: wait long enough that an ordinary
/// read lands, and no longer, because what is waited for is a nicer
/// picture and what waits is the page. The card's figure is the
/// nearest measurement taken in the app: on a launch where every card
/// was a cold lookup (Kitsu's episode page, then AniList's stills
/// where Kitsu has none), four in five landed inside a second.
///
/// This read was timed by hand once, with curl and outside the app:
/// Kitsu's detail, the show's mappings and AniList's banner in series,
/// a new connection for each request, eight runs from a home
/// connection. Seven took 0.67 to 0.72 s and the eighth 1.02 s. That
/// is not the card's measurement: it has one read at a time, and it
/// leaves out the wait for a turn at AniList's gate, which can add up
/// to a second when other lookups are queued. What the two agree on
/// is that an ordinary read lands inside a second and some land just
/// past it.
///
/// The card takes that miss at one second: Home has many cards, and
/// the still a card missed is remembered for the next visit. Here the
/// miss is the page's one banner, and the wait is one page's, so the
/// cap is half a second longer, which catches a read that lands just
/// past the second. It stays under the two seconds the episodes route
/// gives its own AniList chain (`ANILIST_ENRICHMENT_BUDGET`), where a
/// miss loses the page its stills: here a miss only moves the banner
/// to the next opening, so the page is held less for it.
pub const LEAD_ART_WAIT_CAP: Duration = Duration::from_millis(1500);

/// `read`'s answer, waited for no longer than `cap`: `None` past it,
/// or when the read panicked.
///
/// The read is started as a task of its own and is not stopped at the
/// cap: it runs to its end, and whatever it stores it stores. It is
/// not started again, and it goes with the runtime.
pub(crate) async fn within<T, F>(cap: Duration, read: F) -> Option<T>
where
    F: Future<Output = T> + Send + 'static,
    T: Send + 'static,
{
    // Dropping the handle at the cap leaves the task running.
    tokio::time::timeout(cap, tokio::spawn(read))
        .await
        .ok()?
        .ok()
}

/// The artwork the franchise page's banner is picked from: `lead`'s,
/// out of what the walk's reads carried (`read`) and what the app has
/// stored, or, where none of it is wide ([`wants_detail`]), out of the
/// show's detail, read now and waited for no longer than `cap`
/// ([`within`]); past it the artwork is what was held, and the read
/// finishes on its own. `anilist_base` aims that read's banner lookup
/// at a test's server; production passes `None`.
///
/// A presigned link among it is warmed here as a read of the
/// row it came from warms it: the stored detail is read straight from
/// the cache, past the detail read that would. A link whose bytes are
/// kept asks the host for nothing. One whose bytes are not (the fetch
/// failed when its row was written, or the bytes were pruned since) is
/// asked for now, which the host answers only while the signature holds.
pub async fn lead_art(
    state: &Arc<AppState>,
    read: &ReadArt,
    lead: &WatchEntry,
    anilist_base: Option<&str>,
    cap: Duration,
) -> Artwork {
    let pool = &state.cache_pool;
    let mut known = Known {
        detail: read
            .details
            .get(&lead.id)
            .cloned()
            .or_else(|| stored_detail(state, &lead.id)),
        listed: read.listed.get(&lead.id).cloned(),
        entry: Artwork::of_entry(lead),
        remembered: anilist_banner_memo::remembered(pool, &lead.id),
        warmed: anilist_banner_memo::warmed(pool, &lead.id).flatten(),
    };
    if wants_detail(&known) {
        let (state, id) = (Arc::clone(state), lead.id.clone());
        let base = anilist_base.map(str::to_owned);
        let read = async move { read_detail(&state, &id, base.as_deref()).await };
        known.detail = within(cap, read).await.flatten();
    }
    let art = hero_art(known);
    if let Ok(body) = serde_json::to_string(&art) {
        warm_signed_image_urls(state, &body);
    }
    art
}

#[cfg(test)]
#[path = "franchise_art_wait_test.rs"]
mod wait_tests;

#[cfg(test)]
#[path = "franchise_art_test.rs"]
mod tests;
