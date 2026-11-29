//! Placing a show on the direct route: its MyAnimeList id, where the
//! episode map files its episodes there, and how many it has.

use crate::account::episode_map::{EpisodeMap, Target};
use crate::account::provider::ProviderKind;
use crate::app::AppState;
use crate::cache::{meta_cache_get, meta_cache_put};
use crate::scraper::direct::{pack, DirectShow};
use crate::scraper::gate::ScrapePriority;
use crate::scraper::provider::EpisodeRef;

/// What placing a show found: its MyAnimeList id when one is known,
/// and the show the direct route answers for when it can.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Placement {
    /// The MyAnimeList id the show's Kitsu entry gives.
    pub mal: Option<u32>,
    /// The show the direct route plays, `None` when it cannot.
    pub show: Option<DirectShow>,
}

/// Place the Kitsu entry `kitsu_id` on the direct route. The show is
/// placed when its Kitsu entry gives a MyAnimeList id — Kitsu's
/// mapping, or AniList's bridge where Kitsu has none — its episodes'
/// filing on that entry is explained ([`super::shared::map_for`]), and
/// its count is known ([`episode_cap`]). A read that fails places
/// nothing and keeps nothing: the walk runs without the direct route,
/// and since no verdict was reached the row readers still hold the
/// route ahead ([`was_placed`]) until a walk reaches one. A placement
/// that answered — the show on the route, or off it for want of an id,
/// a count or an explained filing — is kept for the row readers. A play
/// of an episode past the show's count (`upto`), or past the episode
/// the hosts confirmed the show's filing as far as, walks without the
/// direct route, the show kept as placed ([`counts_up_to`]).
pub async fn place(
    state: &AppState,
    kitsu_id: &str,
    priority: ScrapePriority,
    upto: Option<u32>,
) -> Placement {
    place_at(state, kitsu_id, priority, upto, None).await
}

/// [`place`] asking AniList at `anilist` — a stub in tests, AniList
/// itself when `None`.
pub(crate) async fn place_at(
    state: &AppState,
    kitsu_id: &str,
    priority: ScrapePriority,
    upto: Option<u32>,
    anilist: Option<&str>,
) -> Placement {
    let mal = match crate::commands::account::resolve_native_media_id(
        state,
        ProviderKind::MyAnimeList,
        kitsu_id,
        anilist,
    )
    .await
    {
        Ok(mal) => mal.map(|m| m.0),
        Err(error) => {
            // Unread, not absent: no placement is kept, so nothing
            // stands in for a verdict the next walk can still reach.
            tracing::debug!(
                kitsu_id,
                ?error,
                "direct route: the MyAnimeList id was not read"
            );
            return Placement::default();
        }
    };
    let Some(mal) = mal else {
        remember_placed(state, kitsu_id, false);
        return Placement::default();
    };
    let (show, through) = match placed_show(state, kitsu_id, mal, priority, anilist).await {
        Placing::Placed(show, through) => (Some(show), through),
        Placing::Excluded => (None, 0),
        // A read failed: whatever the show is, nothing is kept of it.
        Placing::Unread => {
            return Placement {
                mal: Some(mal),
                show: None,
            }
        }
    };
    remember_placed(state, kitsu_id, show.is_some());
    Placement {
        mal: Some(mal),
        show: show.filter(|show| counts_up_to(show, upto) && upto.is_none_or(|n| n <= through)),
    }
}

/// Whether `show`'s listing reaches episode `upto`, when a play names
/// one. An episode past the count is none the hosts confirmed the
/// entry for — one aired since the count was read, an extra filed after
/// the last, or, for a show whose later episodes are the next
/// MyAnimeList entry's, another entry's — so that walk goes without the
/// direct route, and the show stays placed for the episodes it counts.
pub(super) fn counts_up_to(show: &DirectShow, upto: Option<u32>) -> bool {
    upto.is_none_or(|n| usize::try_from(n).is_ok_and(|n| n <= show.listing.len()))
}

/// What placing a show with a MyAnimeList id came to.
enum Placing {
    /// On the route, listed, and the episode its filing holds as far
    /// as ([`super::shared::Filing`]).
    Placed(DirectShow, u32),
    /// Answered off the route: no count, or a filing not explained.
    Excluded,
    /// A read failed, and nothing is known.
    Unread,
}

/// The show the direct route plays for `kitsu_id` on MyAnimeList entry
/// `mal` ([`Placing`]).
async fn placed_show(
    state: &AppState,
    kitsu_id: &str,
    mal: u32,
    priority: ScrapePriority,
    anilist: Option<&str>,
) -> Placing {
    let detail =
        crate::commands::kitsu::kitsu_anime_detail_with_anilist_base(state, kitsu_id, anilist)
            .await;
    let detail = match detail {
        Ok(detail) => detail,
        Err(error) => {
            tracing::debug!(kitsu_id, ?error, "direct route: Kitsu's entry was not read");
            return Placing::Unread;
        }
    };
    // A schedule AniList did not answer is unknown, not absent (a show
    // AniList does not list answers an empty one): whether the show is
    // on air decides the count and the episode the hosts are asked for.
    let airing =
        match crate::commands::airing::airing_get_with_anilist_base(state, kitsu_id, anilist).await
        {
            Ok(airing) => airing,
            Err(error) => {
                tracing::debug!(kitsu_id, ?error, "direct route: the schedule was not read");
                return Placing::Unread;
            }
        };
    let aired = airing.aired;
    let on_air = airing.next_airing_at.is_some();
    let Some(cap) = episode_cap(aired, on_air, detail.episode_count) else {
        return Placing::Excluded;
    };
    let (map, through) =
        match super::shared::map_for(state, &detail, mal, cap, priority, anilist).await {
            Some(Some(filing)) => filing,
            Some(None) => return Placing::Excluded,
            None => return Placing::Unread,
        };
    let show = DirectShow {
        kitsu_id: kitsu_id.to_string(),
        title: detail.canonical_title.clone(),
        listing: listing(mal, &map, cap),
    };
    Placing::Placed(show, through)
}

/// How many episodes the direct route lists. A show on air (AniList
/// schedules its next episode) lists what has aired, held to Kitsu's
/// count when Kitsu has one. Any other show lists Kitsu's count, and
/// AniList's only where Kitsu has none: AniList can file a long show as
/// several entries (Ranma ½'s 161 episodes, an 18-episode entry there),
/// and its count is then one part's. Neither known, or none aired,
/// lists nothing, and the show is not placed: a wrong count would be a
/// cap the strips grey episodes by.
#[must_use]
pub fn episode_cap(aired: Option<u32>, on_air: bool, kitsu: Option<u32>) -> Option<u32> {
    let kitsu = kitsu.filter(|n| *n > 0);
    let cap = match (aired, kitsu) {
        (Some(aired), Some(count)) if on_air => aired.min(count),
        (_, Some(count)) => count,
        (Some(aired), None) => aired,
        (None, None) => return None,
    };
    (cap > 0).then_some(cap)
}

/// Kitsu's episodes `1..=cap` as the direct route lists them: each
/// numbered as Kitsu numbers it, its id the MyAnimeList entry and
/// episode the map files it under ([`pack`]) — the entry Kitsu maps the
/// show to and the same number, where the map leaves it as it is.
#[must_use]
pub fn listing(mal: u32, map: &EpisodeMap, cap: u32) -> Vec<EpisodeRef> {
    (1..=cap)
        .map(|k| {
            let (entry, episode) = match map.target(k) {
                Target::Identity => (mal, k),
                Target::Mapped(write) => (write.entry, write.progress),
            };
            EpisodeRef {
                id: pack(entry, episode),
                number: k,
                number2: None,
                former_tag: None,
                title: None,
            }
        })
        .collect()
}

fn placed_key(kitsu_id: &str) -> String {
    format!("{}{kitsu_id}", crate::cache::families::DIRECT_PLACED)
}

/// Keep whether `kitsu_id`'s placement put it on the direct route, for
/// a day: the count it rests on moves as a show airs.
pub(super) fn remember_placed(state: &AppState, kitsu_id: &str, placed: bool) {
    let ttl = crate::cache::ttl::TRACKER_MAP_UNSETTLED_TTL.as_secs();
    let _ = meta_cache_put(
        &state.cache_pool,
        &placed_key(kitsu_id),
        if placed { "1" } else { "0" },
        ttl,
    );
}

/// Whether `kitsu_id`'s last placement, within its day, put it on the
/// direct route; `None` when no placement is kept for it, or the row
/// cannot be read.
#[must_use]
pub(super) fn was_placed(state: &AppState, kitsu_id: &str) -> Option<bool> {
    match meta_cache_get(&state.cache_pool, &placed_key(kitsu_id)) {
        Ok(Some(body)) => Some(body == "1"),
        _ => None,
    }
}
