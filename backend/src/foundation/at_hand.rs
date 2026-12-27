//! What the app already holds of a show, read without asking anyone:
//! the pages of Kitsu's episodes it kept, and AniList's aired count
//! as the show's own page kept it.

use std::collections::BTreeMap;

use crate::cache::as_of::Reading;
use crate::cache::{meta_cache_get, meta_cache_list_prefix, SqlitePool};
use crate::commands::kitsu::EPISODES_PAGE_LIMIT;
use crate::meta::anilist_airing::AiringStatus;
use crate::meta::kitsu::KitsuEpisode;

use super::episodes::{listed_by_number, Listed, Page};
use super::page_fact;

/// What the kept pages of Kitsu's episodes for `kitsu_id`, a show
/// counting `count`, say of its episodes by their numbers
/// ([`super::episodes::listed_by_number`]). A
/// page past its lifetime is not read, and neither is one that does
/// not parse, nor any while Kitsu's answer that the show is gone
/// stands ([`forget`]: one beside it landed after it). A cache that
/// cannot be read holds nothing. Each page comes with the count of
/// rows Kitsu served on it where the catalogue's read recorded one for
/// the page as it is kept ([`page_fact`]).
pub(super) fn episodes(pool: &SqlitePool, kitsu_id: &str, count: Option<u32>) -> Listed {
    if crate::commands::kitsu_gone::is_gone_in(pool, kitsu_id).unwrap_or(true) {
        return Listed::default();
    }
    let prefix = pages_prefix(kitsu_id);
    let rows = meta_cache_list_prefix(pool, &prefix).unwrap_or_default();
    let pages: BTreeMap<u32, Page> = rows
        .iter()
        .filter_map(|(key, body)| {
            let (place, kept) = page_of(&prefix, key, body)?;
            let served = page_fact::served(pool, kitsu_id, place);
            Some((place, Page { kept, served }))
        })
        .collect();
    listed_by_number(&pages, usize::from(EPISODES_PAGE_LIMIT), count)
}

/// Forget the kept pages of `kitsu_id`'s episodes, and the count of
/// rows Kitsu served on each ([`page_fact`]), when Kitsu answers the
/// show gone. `Some` with whether a page was kept, `None` when the
/// cache could not delete them.
pub(crate) fn forget(pool: &SqlitePool, kitsu_id: &str) -> Option<bool> {
    let prefix = pages_prefix(kitsu_id);
    let kept = !crate::cache::meta_cache_entries_prefix(pool, &prefix)
        .ok()?
        .is_empty();
    let served = format!(
        "{}{kitsu_id}:p",
        crate::cache::families::FOUNDATION_EPISODE_PAGE
    );
    crate::cache::db::meta_cache_delete_prefixes(pool, &[&prefix, &served]).ok()?;
    Some(kept)
}

/// The key every kept page of `kitsu_id`'s episodes starts with.
fn pages_prefix(kitsu_id: &str) -> String {
    format!("{}{kitsu_id}:p", crate::cache::families::KITSU_EPISODES)
}

/// The place and the rows of the page kept under `key`, when it is a
/// page under `prefix` that parses.
fn page_of(prefix: &str, key: &str, body: &str) -> Option<(u32, Vec<KitsuEpisode>)> {
    let place: u32 = key.strip_prefix(prefix)?.parse().ok()?;
    Some((place, serde_json::from_str(body).ok()?))
}

/// Kitsu's length of `kitsu_id`'s episode `episode`, in minutes, as
/// the kept pages of its episodes say it against `count`, the count the
/// page draws, which tells a list numbered on from an earlier season
/// ([`super::episodes::numbered_on`]), read as `reading` reads them:
/// the end of each page that parses is noted in `reading`
/// ([`crate::cache::as_of`]). `None` when no page at hand lists the
/// episode, or it carries no length, and while Kitsu's answer that the
/// show is gone stands, read as `reading` reads it. Kitsu is not asked. A length needs
/// no count of the rows Kitsu served on a page, which only says where
/// its list ends, so none is read.
pub(crate) fn length_minutes_in(
    reading: &Reading<'_>,
    kitsu_id: &str,
    episode: u32,
    count: Option<u32>,
) -> Option<u32> {
    let mark = format!("{}{kitsu_id}", crate::commands::kitsu_gone::GONE_PREFIX);
    if reading.get(&mark).is_some() {
        return None;
    }
    let prefix = pages_prefix(kitsu_id);
    let pages: BTreeMap<u32, Page> = reading
        .under(&prefix, |_| true)
        .iter()
        .filter_map(|kept| {
            let (place, rows) = page_of(&prefix, &kept.key, &kept.body)?;
            reading.rests_on(kept.ends);
            Some((
                place,
                Page {
                    kept: rows,
                    served: None,
                },
            ))
        })
        .collect();
    listed_by_number(&pages, usize::from(EPISODES_PAGE_LIMIT), count)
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
