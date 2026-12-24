//! Where a show's episodes sit on its MyAnimeList entry: the kept
//! answer, and the read behind it.
//!
//! Most shows are alone on their entry, and their episodes are the
//! entry's, number for number. Some share one: MyAnimeList files
//! Attack on Titan's Final Chapters as one entry of two episodes, and
//! Kitsu lists two entries of one episode each, both mapped to it.
//! The second's episode 1 is the entry's episode 2.
//!
//! The rule that explains a shared entry is the tracker episode
//! map's ([`crate::account::episode_map_rules::map_show`]): the Kitsu
//! entries filed on the tracker's entry, in the order they aired, sum
//! exactly to its total. Which Kitsu entries are filed there is
//! public ([`crate::commands::tracker_map::owners_of_mal_entry`]).
//! The entry's total is not, without an account, so a witness is
//! asked for it ([`super::witness`]).
//!
//! The answer is kept per show and entry: thirty days when it is
//! settled, a day when nothing explained the entry, and not at all
//! when a read did not answer, so the next ask reads again.

use std::sync::Arc;

use serde::{Deserialize, Serialize};

use crate::app::AppState;
use crate::cache::{meta_cache_delete, meta_cache_put};
use crate::meta::kitsu::KitsuAnimeRef;
use crate::offer::SourcesOn;
use crate::sources::{Cx, Filing};

use super::witness::Witness;

#[path = "filing_read.rs"]
mod read;

/// What a show's filing row keeps.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub(super) enum Kept {
    /// The show is alone on its entry.
    Alone,
    /// The show shares its entry, and the parts account for it.
    Shared {
        /// How many of the entry's episodes come before the show's
        /// first.
        lead: u32,
        /// How many of the entry's episodes are the show's.
        count: u32,
        /// How many episodes the entry holds in all.
        total: u32,
        /// The label of the source whose answer gave the total.
        witness: String,
        /// The other parts filed on the entry, by Kitsu id, whose
        /// counts the lead is summed from. Empty in a row an earlier
        /// build kept.
        #[serde(default)]
        parts: Vec<String>,
    },
    /// The show shares its entry and nothing explains how.
    Unexplained,
}

impl Kept {
    /// The filing the row stands for.
    pub(super) const fn filing(&self) -> Filing {
        match self {
            Self::Alone => Filing::Alone,
            Self::Shared { lead, count, .. } => Filing::Shared {
                lead: *lead,
                count: *count,
            },
            Self::Unexplained => Filing::Unexplained,
        }
    }

    /// Whether the filing, written at `written`, was read from a part
    /// Kitsu answered gone since, or the cache cannot say
    /// ([`crate::commands::kitsu_gone::marked_since`]). The verdict
    /// deletes such a row where a kept row of who is filed names the
    /// part ([`forget`]), and again once its mark is stored
    /// ([`forget_again`]); one that lapsed first leaves the filing, as
    /// does a build before the verdict deleted any. A shared filing
    /// written while the verdict ran is stamped in or before the mark's
    /// second, so it is not read either. A filing nothing explained
    /// names no part, and says nothing of where the show's episodes
    /// sit: one kept before the verdict, where no kept row of who is
    /// filed named the part any more, or written while the verdict ran
    /// where the cache could not delete it again, stands for the day it
    /// is kept, saying only that the entry is unexplained.
    fn read_from_part_gone_since(&self, pool: &crate::cache::SqlitePool, written: u64) -> bool {
        let Self::Shared { parts, .. } = self else {
            return false;
        };
        crate::commands::kitsu_gone::marked_since(pool, parts.iter().map(String::as_str), written)
    }

    /// How long the row is kept: the lifetimes of a tracker's
    /// episode map, which rests on the same kind of evidence. A
    /// filing that explains the entry is kept as long as a settled
    /// map, and one nothing explained as briefly as an unsettled one,
    /// so that it is read again soon.
    const fn lifetime(&self) -> std::time::Duration {
        match self {
            Self::Alone | Self::Shared { .. } => crate::cache::ttl::TRACKER_MAP_TTL,
            Self::Unexplained => crate::cache::ttl::TRACKER_MAP_UNSETTLED_TTL,
        }
    }
}

/// The key of the filing row for Kitsu's `kitsu_id` on MyAnimeList
/// entry `mal`. The entry is part of the key: a show Kitsu maps to
/// another entry later is read afresh.
pub(super) fn key(kitsu_id: &str, mal: u32) -> String {
    format!(
        "{}{kitsu_id}:m{mal}",
        crate::cache::families::FOUNDATION_FILING
    )
}

/// Forget what is kept of the filings that count Kitsu's `kitsu_id`,
/// which Kitsu has answered gone: its own on every entry, and on each
/// entry whose kept row of who is filed names it, that row (each
/// part's count and dates) and every part's filing, read from it. The
/// next read of any of them asks afresh. The keys of the parts'
/// filings it took, for [`forget_again`]; `None` when a row did not
/// go.
pub(crate) fn forget(pool: &crate::cache::SqlitePool, kitsu_id: &str) -> Option<Vec<String>> {
    /// A part as a kept owners row lists it.
    #[derive(Deserialize)]
    struct Part {
        id: String,
    }
    /// A kept owners row, as far as who it lists.
    #[derive(Deserialize)]
    struct Listed {
        owners: Vec<Part>,
    }
    let sharing = format!("{}m", crate::cache::families::FOUNDATION_SHARING);
    let rows = crate::cache::meta_cache_entries_prefix(pool, &sharing).ok()?;
    let mut forgot = true;
    let mut taken = Vec::new();
    for (row, body) in rows {
        let mal = row
            .strip_prefix(&sharing)
            .and_then(|m| m.parse::<u32>().ok());
        let listed = serde_json::from_str::<Listed>(&body).ok();
        let (Some(mal), Some(listed)) = (mal, listed) else {
            continue;
        };
        if !listed.owners.iter().any(|part| part.id == kitsu_id) {
            continue;
        }
        for part in &listed.owners {
            let filed = key(&part.id, mal);
            forgot &= meta_cache_delete(pool, &filed).is_ok();
            taken.push(filed);
        }
        forgot &= meta_cache_delete(pool, &row).is_ok();
    }
    let own = format!("{}{kitsu_id}:m", crate::cache::families::FOUNDATION_FILING);
    forgot &= crate::cache::meta_cache_delete_prefix(pool, &own).is_ok();
    forgot.then_some(taken)
}

/// Forget the filings that count `kitsu_id` again once Kitsu's answer
/// that it is gone is stored: the parts' filings [`forget`] took,
/// `taken`, whose rows of who is filed it deleted with them, and
/// whatever [`forget`] finds now. A read that wrote one while the
/// answer was being stored looked for an answer it could not see yet,
/// and a filing nothing explains names no part for a reader to judge.
/// A row the cache cannot delete is left for its lifetime.
pub(crate) fn forget_again(pool: &crate::cache::SqlitePool, kitsu_id: &str, taken: &[String]) {
    for filed in taken {
        let _ = meta_cache_delete(pool, filed);
    }
    let _ = forget(pool, kitsu_id);
}

/// The kept filing of Kitsu's `kitsu_id` on MyAnimeList entry `mal`,
/// when a live row says it, and it was not read from a part Kitsu
/// answered gone since ([`Kept::read_from_part_gone_since`]). Asks
/// nothing.
pub(super) fn kept(pool: &crate::cache::SqlitePool, kitsu_id: &str, mal: u32) -> Option<Filing> {
    let (body, written) = kept_row(pool, &key(kitsu_id, mal))?;
    let kept = serde_json::from_str::<Kept>(&body).ok()?;
    (!kept.read_from_part_gone_since(pool, written)).then(|| kept.filing())
}

/// The body of the row under `key` and when it was written, in seconds
/// since 1970-01-01, read together, while the row is within its
/// lifetime as [`crate::cache::meta_cache_get`] reads it. `None` when
/// it is not, or the cache cannot say.
pub(super) fn kept_row(pool: &crate::cache::SqlitePool, key: &str) -> Option<(String, u64)> {
    let row = crate::cache::meta_cache_row(pool, key).ok().flatten()?;
    let live = now().saturating_sub(row.fetched_at) < row.ttl_seconds;
    live.then_some((row.body, row.fetched_at))
}

/// The moment now, in seconds since 1970-01-01, as the cache stamps
/// the rows it writes.
pub(super) fn now() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |since| since.as_secs())
}

/// Whether Kitsu answered one of `ids` gone at or after `begun`, when
/// a read that names them began, or the cache cannot say: the read
/// then predates the answer, and what it found is used but not kept. A
/// row written after the answer reads as one read after it
/// ([`crate::commands::kitsu_gone::marked_since`]), which this read
/// cannot speak for.
pub(super) fn answered_gone_since<'a>(
    pool: &crate::cache::SqlitePool,
    ids: impl IntoIterator<Item = &'a str>,
    begun: u64,
) -> bool {
    crate::commands::kitsu_gone::marked_since(pool, ids, begun)
}

/// What a filing is read with.
pub(super) struct Reading<'a> {
    /// The app's state.
    pub state: &'a Arc<AppState>,
    /// What the source questions are asked with.
    pub cx: &'a Cx,
    /// The witnesses to ask for a shared entry's total, in order.
    pub witnesses: &'a [&'a dyn Witness],
    /// AniList's endpoint for the public id translations. `None`
    /// outside tests.
    pub anilist: Option<&'a str>,
}

/// Where the episodes of `ours` sit on MyAnimeList entry `mal`: the
/// kept answer when there is one, and otherwise read and kept. A read
/// that did not answer is [`Filing::Unread`] and keeps nothing, and
/// one read from a part Kitsu answered gone while it ran is used but
/// not kept ([`keep_unless_answered_gone`]).
///
/// The row is written only here, and only for a caller holding a
/// [`SourcesOn`]: nothing on the released path can write one.
pub(super) async fn filing(
    reading: &Reading<'_>,
    _on: SourcesOn,
    ours: &KitsuAnimeRef,
    mal: u32,
) -> Filing {
    let pool = &reading.state.cache_pool;
    if let Some(filing) = kept(pool, &ours.id, mal) {
        return filing;
    }
    let key = key(&ours.id, mal);
    let begun = now();
    let Some((kept, others)) = read::read(reading, ours, mal).await else {
        return Filing::Unread;
    };
    // Every part found filed there, which a filing nothing explains
    // names none of.
    if let Ok(body) = serde_json::to_string(&kept) {
        let named: Vec<&str> = others.iter().map(String::as_str).collect();
        keep_unless_answered_gone(pool, &key, &body, kept.lifetime().as_secs(), &named, begun);
    }
    kept.filing()
}

/// Keep `body` under `key` for `secs`, as read by a read begun at
/// `begun` that names the parts `named`, unless Kitsu answered one of
/// them gone in or after that second ([`answered_gone_since`]). The
/// answer is looked for again once the row is written, and the row
/// taken back if it came: stored between the first look and the write,
/// it would otherwise stand beside a row a second boundary can stamp
/// after it.
pub(super) fn keep_unless_answered_gone(
    pool: &crate::cache::SqlitePool,
    key: &str,
    body: &str,
    secs: u64,
    named: &[&str],
    begun: u64,
) {
    if answered_gone_since(pool, named.iter().copied(), begun) {
        return;
    }
    let _ = meta_cache_put(pool, key, body, secs);
    if answered_gone_since(pool, named.iter().copied(), begun) {
        let _ = meta_cache_delete(pool, key);
    }
}
