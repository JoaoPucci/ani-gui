//! What a history row leaves behind, removed with the row.
//!
//! A row records the Kitsu id of the show played, or of the show the
//! user linked it to. The app keeps more
//! about the show, keyed by the row's show id or title:
//!
//! - the show's watch stamp (`watched-at:`);
//! - the Continue card its play came from (`guessed-from:`,
//!   [`super::guessed_from`]);
//! - the show the user linked it to (`history-linked:`,
//!   [`super::linked_note`]);
//! - its reverse mapping to Kitsu (`allmanga2kitsu:`), under every
//!   version's key, with the mark a play left beside it;
//! - the title-match rows Continue Watching stored for the row's title
//!   (`title-match:`), under every version's key, but for one a
//!   remaining row searches too — those are keyed by the title
//!   searched, not by the row — and those under any earlier title that
//!   name a Kitsu id the show is known by and no remaining row claims;
//! - the resolution rows whose stream played the show (`play:`), found
//!   by the show id their value carries, and the ones a page of the
//!   show resolved under another key, found by the page their value
//!   carries — with that key's numbering when no history row has the
//!   key and, for a delete, no other resolution row names it
//!   (`history_forget_resolutions`);
//! - the skip times the player cached for its episodes (`aniskip:`),
//!   found by every Kitsu id the show is known by — the one its row
//!   records, the ones its mapping and title match name, the pages
//!   this process saw it played from — with the rows of the key that
//!   carried the MAL id alone, which nothing reads any more;
//! - what a video source with a list of its own remembers of the
//!   show, found by every Kitsu id the show is known by that no
//!   remaining row claims ([`crate::sources::registry::memory::forget`]);
//! - the show's numbering offsets, in the file beside the history.
//!   Clearing removes the offsets of the cleared rows' shows and of
//!   the keys their pages resolved under, not those of shows never in
//!   the history.
//!
//! An expired cache row stays on disk until something overwrites it or
//! the next launch's reclaim deletes it — and the mappings and title
//! matches, which removal reads whatever their age, stay past expiry —
//! so expiry is not removal: deleting a row deletes all of these for
//! its show, and clearing the history deletes them for every show.
//! The order is what a retry needs: nothing goes before what the
//! retry would find it by. The watch stamp and skip times; the other
//! keys' numbering, while the resolution rows that name those keys are
//! still there; the resolution rows; the title matches under earlier
//! titles that name the show's Kitsu ids; the mappings and title
//! matches those ids are found by, which a retry in a later process
//! finds them by besides the id the row records;
//! then the history file; then the
//! removed rows' own offsets ([`sweep_offsets`]).

use crate::app::AppState;
use crate::cache::meta_cache_delete;
use crate::commands::kitsu::{watched_at_key, ALLMANGA_KITSU_VERSION};
use crate::error::Result;

/// The prefixes every history-derived cache entry lives under.
const HISTORY_PREFIXES: [&str; 8] = [
    "watched-at:",
    "guessed-from:",
    "history-linked:",
    "allmanga2kitsu:",
    "title-match:",
    "play:",
    "aniskip:",
    super::kitsu_gone::GONE_PREFIX,
];

/// Delete what the row for `id`, titled `title`, recording `recorded`
/// as the show played and seen played from `pages`, left in the cache,
/// but for what the removal finds things by, which goes after the rest:
/// the resolution rows, which the removal finds with what this returns
/// ([`super::history_forget_resolutions::find_resolutions`]), the title
/// matches under earlier titles that name those ids
/// ([`super::history_forget_titles::forget_title_matches_naming`]), and
/// then the mapping and title matches this finds the show's Kitsu ids
/// by ([`forget_finders`]). Skip
/// times found by a Kitsu id in `claimed` — one a remaining row
/// records, maps to, matched by title or was seen played from — stay
/// with that row's show. Returns the Kitsu ids the show was known by
/// that no remaining row claims.
///
/// # Errors
/// Cache write failures propagate.
pub(crate) fn forget_show(
    state: &AppState,
    id: &str,
    title: &str,
    recorded: Option<&str>,
    pages: &[String],
    claimed: &std::collections::HashSet<String>,
) -> Result<Vec<String>> {
    let pool = &state.cache_pool;
    meta_cache_delete(pool, &watched_at_key(id))?;
    meta_cache_delete(pool, &super::guessed_from::key(id))?;
    meta_cache_delete(pool, &super::linked_note::key(id))?;
    // Every Kitsu id the player could have asked with for this show:
    // the one the row records, the pages this process saw it played
    // from, and for an older row the ones its mapping and title match
    // named.
    let mut kitsu_ids: Vec<String> = recorded.into_iter().map(str::to_owned).collect();
    kitsu_ids.extend(pages.iter().cloned());
    kitsu_ids.extend(super::history_forget_skips::mapping_ids(state, id)?);
    kitsu_ids.extend(super::history_forget_titles::title_match_ids(
        state, id, title,
    )?);
    // Each as its digits, the form the keys forgotten under it carry;
    // a value that is not an id — an empty title match among them —
    // names no page.
    let mut kitsu_ids: Vec<String> = kitsu_ids
        .iter()
        .filter_map(|k| crate::history::kitsu_id_in(k))
        .map(ToOwned::to_owned)
        .collect();
    kitsu_ids.retain(|k| !claimed.iter().any(|c| crate::history::same_kitsu_id(c, k)));
    super::history_forget_skips::forget_skip_times(state, &kitsu_ids)?;
    super::kitsu_gone::forget(state, &kitsu_ids)?;
    crate::sources::registry::memory::forget(state, &kitsu_ids)?;
    Ok(kitsu_ids)
}

/// Delete the row `id`'s reverse mapping under every version's key,
/// with the mark a play left beside it, and the title-match rows
/// stored for it, titled `title`, that no row in `remaining` searches
/// too: what [`forget_show`] finds the show's Kitsu ids by, so a
/// removal deletes them once nothing it finds by those ids is left to
/// delete. The mapping and its mark are keyed by the row's own show
/// id, which no other row has.
///
/// # Errors
/// Cache write failures propagate.
pub(crate) fn forget_finders(
    state: &AppState,
    id: &str,
    title: &str,
    remaining: &[crate::history::HistoryEntry],
) -> Result<()> {
    meta_cache_delete(
        &state.cache_pool,
        &crate::commands::kitsu::allmanga_kitsu_played_key(id),
    )?;
    for version in 1..=ALLMANGA_KITSU_VERSION {
        meta_cache_delete(
            &state.cache_pool,
            &format!("allmanga2kitsu:v{version}:{id}"),
        )?;
    }
    super::history_forget_titles::forget_title_matches(state, id, title, remaining)?;
    Ok(())
}

/// Delete everything every history row left in the cache, all of it or
/// none ([`crate::cache::db::meta_cache_delete_prefixes`]), counting the
/// marks of shows Kitsu answered gone among it as a change of what the
/// steps read ([`super::kitsu_gone::any_mark`]), then what the
/// video sources remember of every show
/// ([`crate::sources::registry::memory::forget_all`]). Clear history
/// calls it once the empty history is written; the offsets go between
/// the two ([`sweep_offsets`]). A failure in either part fails the clear,
/// and a retry drops the rest, since every prefix goes whatever the
/// history holds.
///
/// # Errors
/// Cache write failures propagate.
pub(crate) fn forget_all_after(state: &AppState) -> Result<()> {
    let marked = super::kitsu_gone::any_mark(state);
    crate::cache::db::meta_cache_delete_prefixes(&state.cache_pool, &HISTORY_PREFIXES)?;
    crate::sources::kept_revision::moved_if(marked);
    crate::sources::registry::memory::forget_all(state)
}

/// [`forget_all_after`], for the tests that clear the cache alone.
///
/// # Errors
/// As [`forget_all_after`].
#[cfg(test)]
pub(crate) fn forget_all(state: &AppState) -> Result<()> {
    forget_all_after(state)
}

/// Drop the numbering offsets of the keys in `removed`: the removed
/// rows' own, once the history file no longer holds the rows, and the
/// rowless keys a removed show's page resolved under, before the
/// resolution rows that name them go.
///
/// For a row's own key the order is what keeps the pair whole: a
/// history write that fails leaves the rows with their offsets, and an
/// offsets write that fails leaves offsets without rows, on disk until
/// a later removal or clear names their key. A rowless key's numbering
/// goes before the history
/// write instead, so a retry can still find the key; a removal that
/// then fails has taken it, and a play already under way that writes
/// the key's first row afterwards writes it without its numbering
/// until a resolve stamps it again. A failure here is logged rather
/// than returned, and the removal still succeeds: the numbering stays
/// behind, the row's own as well as a rowless key's, and once the
/// resolution rows go nothing finds a rowless key's again.
///
/// Every other rowless offset stays: a resolve stamps one before the
/// show's first row, and a cached stream played later writes that row
/// through it.
pub(crate) fn sweep_offsets(state: &AppState, removed: &[&str]) {
    let removed = removed.iter().copied().collect();
    if let Err(e) = crate::commands::numbering_offset::forget(state, &removed) {
        tracing::warn!(error = ?e, "offsets removal failed after a history removal");
    }
}
