//! Shows a play could not ask the sources asked by number for, and
//! why, kept for Diagnostics: the show has no MyAnimeList number, it
//! shares its entry with other shows and nothing explains how, or the
//! episode asked is past this show's part of a shared entry. One row
//! per show, its latest reason; Diagnostics lists the newest
//! [`SHOWN`]. Written only in the video sources' mode, by the play's
//! read of the show ([`crate::offer::play`]), from what that read
//! already found: nothing is asked to write it.

use serde::{Deserialize, Serialize};

use crate::cache::{meta_cache_list_prefix, meta_cache_put, SqlitePool};
use crate::sources::{Filing, Numbered, ShowQuery};

/// Why a show was not asked by number.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Why {
    /// It has no MyAnimeList number.
    NoNumber,
    /// It shares its MyAnimeList entry with other shows, and nothing
    /// explains how they share it.
    Unexplained,
    /// The episode asked is past the part of a shared entry that is
    /// this show's.
    OutsideShare,
}

/// One show not asked by number.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Unasked {
    /// The show's Kitsu id.
    pub kitsu_id: String,
    /// Its title, as the play asked for it.
    pub title: String,
    /// Why.
    pub why: Why,
    /// The episode asked, where the reason is the episode's.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub episode: Option<u32>,
    /// When, in seconds since 1970-01-01.
    pub at: u64,
}

/// How many shows Diagnostics lists, newest first.
pub const SHOWN: usize = 20;

/// Why `show`, asked for `episode`, cannot be asked by number: `None`
/// when it can, or nothing is known either way.
#[must_use]
pub fn why(show: &ShowQuery, episode: Option<u32>) -> Option<Why> {
    match (show.numbered(episode.unwrap_or(1)), show.filing) {
        (Numbered::Nowhere, Filing::Unexplained) if show.mal_id.is_some() => Some(Why::Unexplained),
        (Numbered::Nowhere, _) => Some(Why::NoNumber),
        (Numbered::NoSuchEpisode, Filing::Shared { .. }) if episode.is_some() => {
            Some(Why::OutsideShare)
        }
        _ => None,
    }
}

/// Where the row of the show `kitsu_id` is kept.
fn key_of(kitsu_id: &str) -> String {
    format!("{}{kitsu_id}", crate::cache::families::SOURCE_UNASKED)
}

/// How long a row is kept: a month, as long as the episode notes.
const KEPT_SECS: u64 = 30 * 24 * 60 * 60;

/// Keep `unasked`, over what was kept of its show.
pub fn note(pool: &SqlitePool, unasked: &Unasked) {
    let key = key_of(&unasked.kitsu_id);
    let written = serde_json::to_string(unasked)
        .ok()
        .is_some_and(|body| meta_cache_put(pool, &key, &body, KEPT_SECS).is_ok());
    if !written {
        tracing::debug!(
            kitsu_id = unasked.kitsu_id,
            "sources: why a show was not asked by number not kept"
        );
    }
}

/// Keep why `show`, read for a play of `episode`, was not asked by
/// number, when it was not.
pub fn noted(pool: &SqlitePool, show: &ShowQuery, episode: Option<u32>) {
    if show.kitsu_id.is_empty() {
        return;
    }
    let Some(why) = why(show, episode) else {
        // The episode reads to a number now: whatever kept the show
        // off the sources asked by number holds no longer, whether or
        // not one of them is on to ask.
        if matches!(show.numbered(episode.unwrap_or(1)), Numbered::At { .. }) {
            let _ = crate::cache::meta_cache_delete(pool, &key_of(&show.kitsu_id));
        }
        return;
    };
    note(
        pool,
        &Unasked {
            kitsu_id: show.kitsu_id.clone(),
            title: show.title.clone(),
            why,
            episode: episode.filter(|_| why == Why::OutsideShare),
            at: crate::sources::facts::now(),
        },
    );
}

/// The shows kept, newest first, at most [`SHOWN`]; a row that cannot
/// be read is left out.
#[must_use]
pub fn kept(pool: &SqlitePool) -> Vec<Unasked> {
    let rows =
        meta_cache_list_prefix(pool, crate::cache::families::SOURCE_UNASKED).unwrap_or_default();
    let mut kept: Vec<Unasked> = rows
        .iter()
        .filter_map(|(_, body)| serde_json::from_str(body).ok())
        .collect();
    kept.sort_by(|a, b| b.at.cmp(&a.at).then_with(|| a.kitsu_id.cmp(&b.kitsu_id)));
    kept.truncate(SHOWN);
    kept
}

#[cfg(test)]
#[path = "unasked_test.rs"]
mod tests;

#[cfg(test)]
#[path = "unasked_prop_test.rs"]
mod prop_tests;
