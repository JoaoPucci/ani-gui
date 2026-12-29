//! What Diagnostics' "Clear metadata cache" deletes.
//!
//! The button says the watch history and the settings are not
//! affected. So it deletes what was fetched from a service, which the
//! next read fetches again, and keeps what the viewer made or what
//! describes their own history and downloads, which no service can
//! give back:
//!
//! - when each show was last watched (`watched-at`), which orders
//!   Continue;
//! - the Continue card a play came from (`guessed-from`);
//! - the show the viewer linked a history row to (`history-linked`);
//! - the folder a show's downloads were filed under, and what a
//!   downloaded file holds (`download-filed`, `download-held`);
//! - the reverse mapping a play stored, which is the show the viewer
//!   played, with the mark saying a play stored it. A mapping a resolve
//!   guessed is deleted, and so is a mark that does not name the
//!   mapping beside it, which vouches for nothing
//!   ([`crate::commands::kitsu_played`]);
//! - the dub self-check's marks that a watched play of a file was
//!   counted. They are the other half of its record
//!   (`dub-self-check.json`), which the clear leaves: deleting the marks
//!   alone would count a rewatch again. The dub check's verdicts beside
//!   them are cleared.
//!
//! It reads rows whatever their age: an expired row of a kept family,
//! or an expired played mapping and its mark, is left to the launch's
//! reclaim ([`super::reclaim`]), as any expired row is.

use std::collections::{HashMap, HashSet};

use rusqlite::TransactionBehavior;

use super::families;
use super::SqlitePool;
use crate::error::{AniError, Result};

/// The families "Clear metadata cache" keeps whole.
#[must_use]
pub fn kept_families() -> [&'static str; 5] {
    [
        families::WATCHED_AT,
        families::GUESSED_FROM,
        families::LINKED,
        families::DOWNLOAD_FILED,
        families::DOWNLOAD_HELD,
    ]
}

/// Whether `key` is the dub self-check's mark that a watched play of a
/// file was counted, kept beside the file's verdict
/// (`sources::dub::kept`).
fn counted_mark(key: &str) -> bool {
    key.starts_with(families::SOURCE_DUB) && key.ends_with(":counted")
}

/// The keys of `rows` (key, body) that "Clear metadata cache" keeps.
#[must_use]
pub fn kept(rows: &[(String, String)]) -> HashSet<String> {
    let mapping = families::mapping();
    let mappings: HashMap<&str, &str> = rows
        .iter()
        .filter_map(|(key, body)| Some((key.strip_prefix(mapping.as_str())?, body.as_str())))
        .collect();
    let mut kept = HashSet::new();
    for (key, body) in rows {
        if kept_families().iter().any(|family| key.starts_with(family)) || counted_mark(key) {
            kept.insert(key.clone());
        } else if let Some(show) = key.strip_prefix(families::MAPPING_PLAYED) {
            let played = mappings
                .get(show)
                .is_some_and(|mapped| crate::history::same_kitsu_id(mapped, body));
            if played {
                kept.insert(key.clone());
                kept.insert(format!("{mapping}{show}"));
            }
        }
    }
    kept
}

/// Delete every row of the metadata cache but the [`kept`] ones, in one
/// write.
///
/// # Errors
/// [`AniError::Cache`] when SQLite refuses the read or the write; the
/// transaction then leaves every row where it was.
pub fn clear_fetched(pool: &SqlitePool) -> Result<()> {
    let mut conn = pool.get().map_err(|_| AniError::Cache)?;
    let tx = conn
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|_| AniError::Cache)?;
    let rows: Vec<(String, String)> = {
        let mut stmt = tx
            .prepare("SELECT key, body FROM meta_cache")
            .map_err(|_| AniError::Cache)?;
        let rows = stmt
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))
            .map_err(|_| AniError::Cache)?
            .collect::<std::result::Result<Vec<_>, _>>()
            .map_err(|_| AniError::Cache)?;
        rows
    };
    let kept = kept(&rows);
    for (key, _) in rows.iter().filter(|(key, _)| !kept.contains(key)) {
        tx.execute("DELETE FROM meta_cache WHERE key = ?1", [key])
            .map_err(|_| AniError::Cache)?;
    }
    tx.commit().map_err(|_| AniError::Cache)
}

#[cfg(test)]
#[path = "clear_prop_test.rs"]
mod prop_tests;
