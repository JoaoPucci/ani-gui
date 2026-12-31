//! The verdicts the dub check keeps: one row per source, show, episode
//! and file, in a cache family of its own.

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::cache::{meta_cache_get, meta_cache_put, SqlitePool};
use crate::sources::facts::ShowScope;
use crate::sources::notes::Spot;
use crate::sources::{Audio, SourceId};

/// How long a kept verdict answers: thirty days, as a known-bad note
/// does. A file a source replaces is at another address and is judged
/// afresh at once; a file that changes at its address is judged
/// afresh after this.
pub const KEPT_SECS: u64 = 30 * 24 * 60 * 60;

/// What was found of one file served for a dub.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Kept {
    /// A dub: it declares a track to start on, or the comparison found
    /// its audio is not the sub's.
    Real,
    /// The same source's sub, served as a dub.
    SameAsSub,
    /// It says nothing of its audio, and was played unchecked from a
    /// source whose dub is trusted. Answers only while the source's dub
    /// is trusted.
    Unchecked,
}

/// Where the verdict of `source`'s file at `file` for the dub of
/// `episode` of the show `kitsu_id` is kept.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FileKey<'a> {
    /// The source that served the file.
    pub source: SourceId,
    /// The show, by its Kitsu id.
    pub kitsu_id: &'a str,
    /// The episode, as the app numbers it.
    pub episode: &'a str,
    /// The file's address: the stream the source served.
    pub file: &'a str,
}

impl FileKey<'_> {
    fn key(&self) -> String {
        let digest = Sha256::digest(self.file.as_bytes());
        let short: String = digest[..8].iter().map(|b| format!("{b:02x}")).collect();
        format!(
            "{}{}",
            crate::cache::families::SOURCE_DUB,
            ShowScope::new(self.source, self.kitsu_id, Audio::Dub)
                .named_with(&format!("e{}:{short}", self.episode))
        )
    }
}

/// What is kept of the file at `at`, while it answers. Nothing kept,
/// or a row that cannot be read, is `None`.
#[must_use]
pub fn read(pool: &SqlitePool, at: &FileKey<'_>) -> Option<Kept> {
    meta_cache_get(pool, &at.key())
        .ok()
        .flatten()
        .and_then(|body| serde_json::from_str(&body).ok())
}

/// Keep `found` of the file at `at`.
pub fn keep(pool: &SqlitePool, at: &FileKey<'_>, found: Kept) {
    let written = serde_json::to_string(&found)
        .ok()
        .is_some_and(|body| meta_cache_put(pool, &at.key(), &body, KEPT_SECS).is_ok());
    if !written {
        tracing::debug!(
            source = at.source.label(),
            "sources: a dub verdict not kept"
        );
    }
}

/// Where the mark that the self-check counted the file at `at` is kept:
/// beside its verdict.
fn counted_key(at: &FileKey<'_>) -> String {
    format!("{}{COUNTED}", at.key())
}

/// What a counted mark's key ends with, past its file's verdict key.
const COUNTED: &str = ":counted";

/// Whether `key` is a mark that the self-check counted a file: what
/// "Clear metadata cache" keeps of this family ([`crate::cache::clear`]).
#[must_use]
pub fn is_counted_key(key: &str) -> bool {
    key.starts_with(crate::cache::families::SOURCE_DUB) && key.ends_with(COUNTED)
}

/// Whether the self-check counted a play of the file at `at`, within
/// [`KEPT_SECS`] ([`super::install`]).
#[must_use]
pub fn counted(pool: &SqlitePool, at: &FileKey<'_>) -> bool {
    meta_cache_get(pool, &counted_key(at))
        .ok()
        .flatten()
        .is_some()
}

/// Mark the file at `at` counted by the self-check, and say whether it
/// was not yet: only its first play watched is counted. A mark that
/// cannot be written counts nothing, so a store that keeps nothing does
/// not count every play of the file as its first.
pub fn mark_counted(pool: &SqlitePool, at: &FileKey<'_>) -> bool {
    // One mark at a time, so two plays of a file watched at once are
    // not both its first.
    static MARKING: std::sync::Mutex<()> = std::sync::Mutex::new(());
    let _turn = MARKING
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    !counted(pool, at) && meta_cache_put(pool, &counted_key(at), "", KEPT_SECS).is_ok()
}

/// Take the counted mark off the file at `at`: its count was not kept,
/// so its next play watched is counted.
pub fn unmark_counted(pool: &SqlitePool, at: &FileKey<'_>) {
    if crate::cache::meta_cache_delete(pool, &counted_key(at)).is_err() {
        tracing::debug!(
            source = at.source.label(),
            "sources: a counted mark not taken off"
        );
    }
}

/// Where the mark that `spot`'s file held no dub is kept: beside the
/// verdicts, per source, show and episode as the source numbers it.
fn spot_key(spot: &Spot) -> String {
    format!(
        "{}{}",
        crate::cache::families::SOURCE_DUB,
        ShowScope::new(spot.source, &spot.kitsu_id, Audio::Dub)
            .named_with(&format!("{}e{}:none", spot.at, spot.episode))
    )
}

/// Mark that the file `spot`'s source served for the dub held none:
/// why its known-bad note was written, which a play skipping the source
/// for that note reads to say there is no dub
/// ([`crate::sources::notes::note_bad`]).
pub fn mark_no_dub(pool: &SqlitePool, spot: &Spot, sub_served: bool) {
    let body = if sub_served { SUB_SERVED } else { NO_SUB_SEEN };
    if meta_cache_put(pool, &spot_key(spot), body, KEPT_SECS).is_err() {
        tracing::debug!(
            source = spot.source.label(),
            "sources: a no-dub mark not kept"
        );
    }
}

/// Whether `spot`'s file was found to hold no dub, within
/// [`KEPT_SECS`]: `Some` with whether the source was seen serving the
/// episode's sub, the file served as the dub being that sub.
#[must_use]
pub fn no_dub(pool: &SqlitePool, spot: &Spot) -> Option<bool> {
    meta_cache_get(pool, &spot_key(spot))
        .ok()
        .flatten()
        .map(|body| body == SUB_SERVED)
}

/// A no-dub mark's body when the file was the source's sub.
const SUB_SERVED: &str = "sub_served";
/// A no-dub mark's body when no sub was seen.
const NO_SUB_SEEN: &str = "no_sub_seen";
