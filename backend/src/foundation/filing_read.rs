//! A show's filing on its MyAnimeList entry, read afresh. Split from
//! `filing.rs` so each file stays inside the complexity ratchet's
//! per-file bar.

use crate::account::episode_map::{EpisodeMap, Evidence, KitsuShow, Shape, TrackerShow};
use crate::meta::kitsu::KitsuAnimeRef;

use super::super::witness::{total, Total};
use super::{Kept, Reading};

/// A Kitsu entry as the episode map's rule reads it.
fn kitsu_show_of(anime: &KitsuAnimeRef) -> KitsuShow {
    KitsuShow {
        id: anime.id.clone(),
        episodes: anime.episode_count,
        start: anime.start_date.clone(),
        end: anime.end_date.clone(),
    }
}

/// Who is filed on a MyAnimeList entry, as read and kept: the Kitsu
/// entries, and whether Kitsu's pages held every mapping.
#[derive(serde::Serialize, serde::Deserialize)]
struct Owners {
    owners: Vec<KitsuShow>,
    complete: bool,
}

/// How long who is filed on an entry is kept, in seconds.
///
/// As long as a settled filing ([`crate::cache::ttl::TRACKER_MAP_TTL`]),
/// thirty days, once Kitsu listed every mapping and every part has an
/// episode count and an end: a launch then does not ask it again of
/// Kitsu and AniList for every show it checks. A part Kitsu maps to the
/// entry later is not in the row, and its own read asks afresh
/// ([`owners`]).
///
/// A day otherwise ([`crate::cache::ttl::TRACKER_MAP_UNSETTLED_TTL`]):
/// the row keeps the other parts' counts and dates, which the filing
/// sums, and a part still airing changes them. Kept longer, a filing
/// left unexplained, and kept a day so that it is read again soon,
/// would be read again from the same row.
pub(super) fn owners_kept_secs(owners: &[KitsuShow], complete: bool) -> u64 {
    let settled = complete
        && owners
            .iter()
            .all(|k| k.episodes.is_some_and(|n| n > 0) && k.end.is_some());
    if settled {
        crate::cache::ttl::TRACKER_MAP_TTL.as_secs()
    } else {
        crate::cache::ttl::TRACKER_MAP_UNSETTLED_TTL.as_secs()
    }
}

fn owners_key(mal: u32) -> String {
    format!("{}m{mal}", crate::cache::families::FOUNDATION_SHARING)
}

/// The key of the row saying the read of who is filed on `mal` was
/// refused, kept for as long as the refusal said to stay away.
fn refused_key(mal: u32) -> String {
    format!("{}r{mal}", crate::cache::families::FOUNDATION_SHARING)
}

/// The longest a refusal is remembered, whatever it asked for: AniList
/// asks a client past its limit to wait a minute.
const REFUSAL_KEPT_MAX_SECS: u64 = 5 * 60;

/// Whether this read is a card's check, background work, whose refusals
/// are remembered. A read the viewer waits on (a show page, a play)
/// asks in the viewer's share, which a card check's refusal — most
/// often the gate's own, the background share spent — says nothing
/// about; and its own refusal is not handed to the card checks either.
fn remembers_refusals() -> bool {
    !matches!(
        crate::meta::anilist_gate::current_class(),
        crate::meta::anilist_gate::Class::Interactive
    )
}

/// Remember that a card check's read of who is filed on `mal` failed
/// with `error`, when it is a refusal that says when to come back: for
/// that long, the next card check does not ask again. Any other
/// failure, and any read the viewer waits on ([`remembers_refusals`]),
/// keeps nothing.
fn remember_refusal(pool: &crate::cache::SqlitePool, mal: u32, error: &crate::error::AniError) {
    if !remembers_refusals() {
        return;
    }
    let crate::error::AniError::RateLimited {
        retry_after_secs: Some(secs),
        ..
    } = error
    else {
        return;
    };
    let secs = (*secs).clamp(1, REFUSAL_KEPT_MAX_SECS);
    let _ = crate::cache::meta_cache_put(pool, &refused_key(mal), "", secs);
}

/// Who is filed on MyAnimeList entry `mal`, as Kitsu's show `ours`
/// reads it: the tracker episode map's ownership test
/// ([`crate::commands::tracker_map::owners_of_mal_entry`]), kept
/// as long as [`owners_kept_secs`] says. `None` for a read that failed, which keeps
/// nothing but a card check's refusal: one that said when to come back
/// is not asked again by a card check before then
/// ([`remember_refusal`]).
///
/// A kept row that lists every owner and not `ours` was kept before
/// Kitsu mapped `ours` to the entry — `ours` reached the entry by its
/// own mapping, which the ownership test reads — so it does not speak
/// for `ours`, and the read asks afresh. A row that did not list every
/// owner is used as it is: it says the set is unknown either way.
async fn owners(reading: &Reading<'_>, ours: &str, mal: u32) -> Option<Owners> {
    let pool = &reading.state.cache_pool;
    let kept = crate::cache::meta_cache_get(pool, &owners_key(mal))
        .ok()
        .flatten()
        .and_then(|body| serde_json::from_str::<Owners>(&body).ok())
        .filter(|kept| !kept.complete || kept.owners.iter().any(|k| k.id == ours));
    if kept.is_some() {
        return kept;
    }
    // A card check refused a moment ago, and told when to come back:
    // not yet.
    if remembers_refusals()
        && matches!(
            crate::cache::meta_cache_get(pool, &refused_key(mal)),
            Ok(Some(_))
        )
    {
        return None;
    }
    let (owners, complete) =
        crate::commands::tracker_map::owners_of_mal_entry(reading.state, mal, reading.anilist)
            .await
            .inspect_err(|error| {
                remember_refusal(pool, mal, error);
                tracing::debug!(
                    mal,
                    ?error,
                    "foundation: the Kitsu entries filed on the entry were not read"
                );
            })
            .ok()?;
    let read = Owners {
        owners: owners.iter().map(kitsu_show_of).collect(),
        complete,
    };
    if let Ok(body) = serde_json::to_string(&read) {
        let secs = owners_kept_secs(&read.owners, read.complete);
        let _ = crate::cache::meta_cache_put(pool, &owners_key(mal), &body, secs);
    }
    Some(read)
}

/// Every Kitsu entry filed on MyAnimeList entry `mal`, `ours` first:
/// those the ownership test says own it ([`owners`]), mapped to it on
/// Kitsu by its id or by an AniList media recording it, and whose own
/// id resolution lands there. `Some(None)` when Kitsu's pages did not
/// hold every mapping, which leaves the set unknown. `None` for a
/// read that failed.
async fn sharing(
    reading: &Reading<'_>,
    ours: &KitsuAnimeRef,
    mal: u32,
) -> Option<Option<Vec<KitsuShow>>> {
    let Owners { owners, complete } = owners(reading, &ours.id, mal).await?;
    if !complete {
        return Some(None);
    }
    let others = owners.into_iter().filter(|a| a.id != ours.id);
    Some(Some(
        std::iter::once(kitsu_show_of(ours)).chain(others).collect(),
    ))
}

/// How many episodes the entries in `sharing` have between them.
/// `None` when one of them has no count, or they overflow a number.
pub(super) fn sum_of(sharing: &[KitsuShow]) -> Option<u32> {
    sharing.iter().try_fold(0u32, |sum, k| {
        k.episodes
            .filter(|n| *n > 0)
            .and_then(|n| sum.checked_add(n))
    })
}

/// The show's place on a shared entry as `map` files it: how many of
/// the entry's episodes come before its first, and how many are its
/// own. `None` unless the map is the shared-entry rule's, filing the
/// whole show, from its first episode, on entry `mal` and nowhere
/// else.
pub(super) fn place_on(map: &EpisodeMap, mal: u32) -> Option<(u32, u32)> {
    let [segment] = map.segments.as_slice() else {
        return None;
    };
    let whole = map.shape == Shape::SharedEntry
        && segment.entry == mal
        && segment.kitsu_from == 1
        && segment.extras_after.is_empty();
    whole.then_some((segment.lead, segment.kitsu_to))
}

/// The filing of `ours` on MyAnimeList entry `mal`, past its kept
/// row. `None` when a read did not answer: the Kitsu entries filed on
/// the entry, or the entry's total, which some witness did not answer
/// for and none settled (or there was no witness to ask).
///
/// A show alone on its entry is filed without asking any site. How
/// far the entry goes is each source's to find.
pub(super) async fn read(reading: &Reading<'_>, ours: &KitsuAnimeRef, mal: u32) -> Option<Kept> {
    let Some(sharing) = sharing(reading, ours, mal).await? else {
        return Some(Kept::Unexplained);
    };
    if sharing.iter().all(|k| k.id == ours.id) {
        return Some(Kept::Alone);
    }
    let Some(sum) = sum_of(&sharing) else {
        return Some(Kept::Unexplained);
    };
    let witness = match total(reading.cx, reading.witnesses, mal, sum).await {
        Total::Exactly(witness) => witness,
        Total::More | Total::Unconfirmed => return Some(Kept::Unexplained),
        Total::Unanswered => return None,
    };
    let map = crate::account::episode_map_rules::map_show(&Evidence {
        kitsu: kitsu_show_of(ours),
        entry: TrackerShow {
            id: mal,
            episodes: Some(sum),
            ..TrackerShow::default()
        },
        sharing,
        ..Evidence::default()
    });
    Some(match place_on(&map, mal) {
        Some((lead, count)) => Kept::Shared {
            lead,
            count,
            total: sum,
            witness: witness.label().to_string(),
        },
        None => Kept::Unexplained,
    })
}

#[cfg(test)]
#[path = "filing_prop_test.rs"]
mod prop_tests;
