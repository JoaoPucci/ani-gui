//! How many rows Kitsu served on a page of a show's episodes.
//!
//! The app keeps a page as the rows its parser kept, and the parser
//! drops a row Kitsu gives neither a title nor an air date. How many
//! rows Kitsu served is therefore not in a kept page, and it is what
//! says whether Kitsu's list goes on past the page
//! ([`super::episodes`]).
//!
//! The catalogue's read records it when it is the one that fetched
//! the page, in a row of its own beside the page. The count is of one
//! writing of the page: it names the second that page was written and
//! a digest of its rows, and it is read only while the kept page
//! still has that second and those rows. A page another reader kept,
//! or has written again since with other rows or at another second,
//! has no count. A page written again with the same rows inside the
//! same second is not told apart from the page counted.
//!
//! A count lives as long as its page was to live when the count was
//! recorded, and past that it is no count.
//!
//! Written only in the video sources' mode. A row here that does not
//! parse, or that an older build wrote in another shape, is no count.

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::cache::{families, SqlitePool};
use crate::cache::{meta_cache_fetched_at, meta_cache_get, meta_cache_put, meta_cache_row};
use crate::meta::kitsu::KitsuEpisode;
use crate::offer::SourcesOn;

/// What is kept of one page's count.
#[derive(Debug, Serialize, Deserialize)]
struct Fact {
    /// How many rows Kitsu served on the page.
    served: usize,
    /// When the page counted was written, in seconds since the
    /// epoch.
    written: u64,
    /// A digest of the page counted, as it is kept.
    rows: String,
}

fn key(kitsu_id: &str, place: u32) -> String {
    format!("{}{kitsu_id}:p{place}", families::FOUNDATION_EPISODE_PAGE)
}

fn page_key(kitsu_id: &str, place: u32) -> String {
    format!("{}{kitsu_id}:p{place}", families::KITSU_EPISODES)
}

/// The digest a count names its page by: of the page's kept body.
fn digest(body: &str) -> String {
    format!("{:x}", Sha256::digest(body.as_bytes()))
}

/// Record that Kitsu served `served` rows on page `place` of
/// `kitsu_id`, of which `episodes` were kept. Nothing is recorded
/// when the kept page is not those episodes: it was not kept, or
/// another reader has written it since with other rows, and the
/// count is not that page's. A page another reader has written
/// since with the same rows is taken for the one fetched. Kept as
/// long as the page is.
///
/// Taking a [`SourcesOn`] is what keeps the released path from
/// writing one.
pub(super) fn record(
    pool: &SqlitePool,
    _on: SourcesOn,
    kitsu_id: &str,
    place: u32,
    episodes: &[KitsuEpisode],
    served: usize,
) {
    let Ok(Some(page)) = meta_cache_row(pool, &page_key(kitsu_id, place)) else {
        return;
    };
    if serde_json::to_string(episodes).ok().as_deref() != Some(page.body.as_str()) {
        return;
    }
    let fact = Fact {
        served,
        written: page.fetched_at,
        rows: digest(&page.body),
    };
    if let Ok(body) = serde_json::to_string(&fact) {
        let _ = meta_cache_put(pool, &key(kitsu_id, place), &body, page.ttl_seconds);
    }
}

/// How many rows Kitsu served on page `place` of `kitsu_id`, when a
/// count was recorded for the page as it is kept now: the same rows,
/// written in the same second.
pub(super) fn served(pool: &SqlitePool, kitsu_id: &str, place: u32) -> Option<usize> {
    let body = meta_cache_get(pool, &key(kitsu_id, place)).ok()??;
    let fact: Fact = serde_json::from_str(&body).ok()?;
    let page = page_key(kitsu_id, place);
    let written = meta_cache_fetched_at(pool, &page).ok()??;
    let kept = meta_cache_get(pool, &page).ok()??;
    let same = i64::try_from(fact.written).ok() == Some(written) && fact.rows == digest(&kept);
    same.then_some(fact.served)
}

#[cfg(test)]
#[path = "page_fact_test.rs"]
mod tests;
