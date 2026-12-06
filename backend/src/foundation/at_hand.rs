//! What the app already holds of a show, read without asking anyone:
//! the pages of Kitsu's episodes it kept, and AniList's aired count
//! as the show's own page kept it.

use std::collections::BTreeMap;

use crate::cache::{meta_cache_get, meta_cache_list_prefix, SqlitePool};
use crate::commands::kitsu::EPISODES_PAGE_LIMIT;
use crate::meta::anilist_airing::AiringStatus;
use crate::meta::kitsu::KitsuEpisode;

use super::episodes::{listed, Listed};

/// What the kept pages of Kitsu's episodes for `kitsu_id` say. A
/// page past its lifetime is not read, and neither is one that does
/// not parse. A cache that cannot be read holds nothing.
pub(super) fn episodes(pool: &SqlitePool, kitsu_id: &str) -> Listed {
    let prefix = format!("{}{kitsu_id}:p", crate::cache::families::KITSU_EPISODES);
    let rows = meta_cache_list_prefix(pool, &prefix).unwrap_or_default();
    let pages: BTreeMap<u32, Vec<KitsuEpisode>> = rows
        .iter()
        .filter_map(|(key, body)| {
            let place = key.strip_prefix(&prefix)?.parse().ok()?;
            Some((place, serde_json::from_str(body).ok()?))
        })
        .collect();
    listed(&pages, usize::from(EPISODES_PAGE_LIMIT))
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
