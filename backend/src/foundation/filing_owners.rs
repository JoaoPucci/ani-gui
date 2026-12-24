//! Who is filed on a MyAnimeList entry, as a show's filing reads it,
//! kept, and a card check's refusal of that read remembered. Split from
//! `filing_read.rs` so each file stays inside the complexity ratchet's
//! per-file bar.

use crate::account::episode_map::KitsuShow;

use super::{kitsu_show_of, Reading};

/// Who is filed on a MyAnimeList entry, as read and kept: the Kitsu
/// entries, and whether Kitsu's pages held every mapping.
#[derive(serde::Serialize, serde::Deserialize)]
pub(super) struct Owners {
    pub(super) owners: Vec<KitsuShow>,
    pub(super) complete: bool,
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
/// as long as [`owners_kept_secs`] says. `None` for a read that
/// failed, which keeps nothing but a card check's refusal: one that
/// said when to come back is not asked again by a card check before
/// then ([`remember_refusal`]).
///
/// A kept row that lists every owner and not `ours` was kept before
/// Kitsu mapped `ours` to the entry — `ours` reached the entry by its
/// own mapping, which the ownership test reads — so it does not speak
/// for `ours`, and the read asks afresh. A row that did not list every
/// owner is used as it is: it says the set is unknown either way.
///
/// A kept row listing a part Kitsu answered gone in or after the
/// second the row was written is not used either
/// ([`crate::commands::kitsu_gone::marked_since`]): Kitsu's verdict
/// deleted every such row, so one beside it was kept by a build before
/// the verdict deleted them, or written while the verdict ran, between
/// its deletes and its mark. A row written after the mark is read like
/// any other: Kitsu's mappings listed the part then, beside a mark it
/// no longer stands by (an entry it restored). A read under way when
/// Kitsu answered a part it lists gone is used but not kept
/// ([`super::super::keep_unless_answered_gone`]): written after the
/// mark, it would read as one read after it.
pub(super) async fn owners(reading: &Reading<'_>, ours: &str, mal: u32) -> Option<Owners> {
    let pool = &reading.state.cache_pool;
    let key = owners_key(mal);
    let row = super::super::kept_row(pool, &key);
    let written = row.as_ref().map_or(0, |(_, written)| *written);
    let kept = row
        .and_then(|(body, _)| serde_json::from_str::<Owners>(&body).ok())
        .filter(|kept| !kept.complete || kept.owners.iter().any(|k| k.id == ours))
        .filter(|kept| {
            let parts = kept.owners.iter().map(|k| k.id.as_str());
            !crate::commands::kitsu_gone::marked_since(pool, parts, written)
        });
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
    let begun = super::super::now();
    // A card check's read counts as the grouping read's own class; the
    // viewer's stays the viewer's.
    let (owners, complete) = crate::meta::anilist_gate::as_spare(
        crate::commands::tracker_map::owners_of_mal_entry(reading.state, mal, reading.anilist),
    )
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
        let named: Vec<&str> = read.owners.iter().map(|k| k.id.as_str()).collect();
        super::super::keep_unless_answered_gone(pool, &key, &body, secs, &named, begun);
    }
    Some(read)
}
