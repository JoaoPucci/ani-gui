//! What the app already holds of a show, read without asking anyone:
//! the pages of Kitsu's episodes it kept, and AniList's aired count
//! as the show's own page kept it.

use std::collections::BTreeMap;

use crate::cache::{meta_cache_get, meta_cache_list_prefix, SqlitePool};
use crate::commands::kitsu::EPISODES_PAGE_LIMIT;
use crate::meta::anilist_airing::AiringStatus;
use crate::meta::kitsu::KitsuEpisode;

use super::episodes::{listed, Listed, Page};
use super::page_fact;

/// What the kept pages of Kitsu's episodes for `kitsu_id` say. A
/// page past its lifetime is not read, and neither is one that does
/// not parse. A cache that cannot be read holds nothing. Each page
/// comes with the count of rows Kitsu served on it where the
/// catalogue's read recorded one for the page as it is kept
/// ([`page_fact`]).
pub(super) fn episodes(pool: &SqlitePool, kitsu_id: &str) -> Listed {
    let prefix = format!("{}{kitsu_id}:p", crate::cache::families::KITSU_EPISODES);
    let rows = meta_cache_list_prefix(pool, &prefix).unwrap_or_default();
    let pages: BTreeMap<u32, Page> = rows
        .iter()
        .filter_map(|(key, body)| {
            let place: u32 = key.strip_prefix(&prefix)?.parse().ok()?;
            let kept: Vec<KitsuEpisode> = serde_json::from_str(body).ok()?;
            let served = page_fact::served(pool, kitsu_id, place);
            Some((place, Page { kept, served }))
        })
        .collect();
    listed(&pages, usize::from(EPISODES_PAGE_LIMIT))
}

/// Kitsu's length of `kitsu_id`'s episode `episode`, in minutes, as
/// the kept pages of its episodes say it. `None` when no page at hand
/// lists the episode, or it carries no length. Kitsu is not asked.
pub(crate) fn length_minutes(pool: &SqlitePool, kitsu_id: &str, episode: u32) -> Option<u32> {
    episodes(pool, kitsu_id)
        .episodes
        .iter()
        .find(|facts| facts.number == episode)?
        .length_minutes
        .map(std::num::NonZeroU32::get)
}

/// How many episodes of `kitsu_id` AniList says have aired, as the
/// row the show's page keeps says it. `None` when no row is kept,
/// when it is past its lifetime, when it does not parse, or when
/// AniList had no count. AniList is not asked.
pub(super) fn anilist_aired(pool: &SqlitePool, kitsu_id: &str) -> Option<u32> {
    let key = format!("{}{kitsu_id}", crate::cache::families::AIRING);
    let body = meta_cache_get(pool, &key).ok()??;
    serde_json::from_str::<AiringStatus>(&body).ok()?.aired
}
