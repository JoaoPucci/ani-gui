//! Storing a title-match row: only for a title a history row carries
//! — and the retired segments a bare row's rows may sit under. Split
//! from `history_forget_titles` for the per-file complexity bar.

use crate::app::AppState;
use crate::commands::history_title_tail::without_episode_tail;
use crate::commands::kitsu::{title_match_key, title_match_put, RETIRED_TITLE_MATCH_SEGMENTS};
use crate::error::Result;
use crate::history::HistoryEntry;
use crate::scraper::provider::{ProviderId, ShowKey};

/// [`store_title_match_for_year`] for a row that names no year — the
/// form the tests store with.
///
/// # Errors
/// History read and cache write failures propagate.
#[cfg(test)]
pub(crate) fn store_title_match(
    state: &AppState,
    provider: Option<ProviderId>,
    title: &str,
    cour: u32,
    kitsu_id: &str,
) -> Result<()> {
    store_title_match_for_year(state, provider, title, None, cour, kitsu_id, None)
}

/// Which window of the app decided a title match, and where the match
/// falls among that window's decisions: `by` names the window for as
/// long as it lives, and `n` grows with each match it decides. A
/// window tries a write that failed again later, and a write decided
/// earlier can land after one decided since.
#[derive(Debug, Clone, PartialEq, Eq, serde::Deserialize)]
pub(crate) struct Decided {
    pub by: String,
    pub n: u64,
}

/// Whether a title match decided as `incoming` is stored where the
/// last one taken was decided as `stored`: over nothing, over another
/// window's, and over its own window's from the same place on — a
/// retry of the stored decision is stored again. A window's places
/// mean nothing to another's: a window gone takes its retries with it,
/// and the newest window's decisions are the ones still coming.
#[must_use]
pub(crate) fn stores_over(stored: Option<&Decided>, incoming: &Decided) -> bool {
    stored.is_none_or(|s| s.by != incoming.by || incoming.n >= s.n)
}

/// Store a title-match row, with the history held — for a title a
/// history row carries. Continue Watching stores one when a row's
/// search settles, and the user can remove the row before it does;
/// with no row searching that title there is nothing to match, and
/// storing it would bring back what the removal took. Nor is one
/// stored for something that is not a Kitsu id. A row that names
/// `year` keeps its guess under the title keyed by it
/// ([`crate::commands::title_match_year::keyed_title`]). A match that
/// names its decision is not stored where the same window took a newer
/// decision under the same key, whichever row's it was and whether or
/// not its write landed ([`stores_over`]): the renderer tries a failed
/// write again later, and the request is answered all the same.
///
/// # Errors
/// History read and cache write failures propagate.
pub(crate) fn store_title_match_for_year(
    state: &AppState,
    provider: Option<ProviderId>,
    title: &str,
    year: Option<u32>,
    cour: u32,
    kitsu_id: &str,
    decided: Option<&Decided>,
) -> Result<()> {
    let Some(kitsu_id) = crate::history::kitsu_id_in(kitsu_id) else {
        return Ok(());
    };
    crate::history::guard::hold(&state.history_path, |held| {
        if !held.rows()?.iter().any(|e| searches(e, provider, title)) {
            return Ok(());
        }
        let keyed = crate::commands::title_match_year::keyed_title(title, year);
        let Some(decided) = decided else {
            return title_match_put(state, provider, &keyed, cour, kitsu_id);
        };
        let key = title_match_key(provider, &keyed, cour);
        let stored = held.title_match_decision(&key).map(|(by, n)| Decided {
            by: by.to_owned(),
            n,
        });
        if !stores_over(stored.as_ref(), decided) {
            return Ok(());
        }
        // Kept before the write: one that fails is tried again later,
        // and holds an older decision's retries back meanwhile.
        held.title_match_decided(&key, &decided.by, decided.n);
        title_match_put(state, provider, &keyed, cour, kitsu_id)
    })
}

/// Whether `title` is one a history row `entry` could be searched by:
/// the row's title as listed or less a legacy episode tail, on the
/// row's provider, compared the way the cache key folds a title.
/// Continue Watching sends the title less the tail, the only form the
/// resume lookup reads ([`super::title_match_rows::current_title_match_id`]);
/// a write of the title as listed is let through and read by nothing
/// but a removal.
fn searches(entry: &HistoryEntry, provider: Option<ProviderId>, title: &str) -> bool {
    let wanted = title.trim().to_lowercase();
    ShowKey::parse(&entry.id).provider == provider
        && [entry.title.as_str(), without_episode_tail(&entry.title)]
            .iter()
            .any(|searched| searched.trim().to_lowercase() == wanted)
}

/// The last version that wrote under a retired segment: the segment
/// left with its provider before the version after it.
const LAST_RETIRED_SEGMENT_VERSION: u32 = 3;

/// The key prefixes a bare row's title matches for `normalized` may
/// also sit under: the segments retired with the provider whose rows
/// were bare ([`RETIRED_TITLE_MATCH_SEGMENTS`]), every cour to follow.
/// A row whose key names a provider has none.
pub(crate) fn retired_title_match_prefixes(
    provider: Option<ProviderId>,
    normalized: &str,
) -> Vec<String> {
    if provider.is_some() {
        return Vec::new();
    }
    (crate::commands::kitsu::FIRST_SEGMENTED_TITLE_MATCH_VERSION..=LAST_RETIRED_SEGMENT_VERSION)
        .flat_map(|version| {
            RETIRED_TITLE_MATCH_SEGMENTS
                .iter()
                .map(move |segment| format!("title-match:v{version}:{segment}:{normalized}:c"))
        })
        .collect()
}
