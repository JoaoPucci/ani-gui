//! A handoff's watch the history did not take, kept for the renderer to
//! try again.
//!
//! An external player or Syncplay handoff records its watch once the
//! program it handed the stream to has started, so the route cannot
//! answer the handoff failed: the program is open. A watch the history
//! refused is kept here instead, under a token the route answers with
//! (`unsaved_watch`), and the renderer sends it back
//! (`POST /api/play/unsaved-watch/:token`) on the same retries, and
//! with the same notice, as a watch of its own player's.
//!
//! The watches live in this process, by history file, the last 32 of
//! them (`KEPT`) and as many tokens of those recorded: a backend that
//! restarted has none, and a token from before, or one past what is
//! kept, answers that the play is no longer on record. A token names
//! its process, so one from before a restart never finds another
//! watch. A removal of the show or a clear of the history since the
//! handoff stands over a try, and so does a row watched after the
//! moment the try asks from: the handoff's failed try, or the later
//! moment the renderer names ([`retry`],
//! [`crate::history::guard::watched_after`]).

use std::collections::{BTreeMap, VecDeque};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock, PoisonError};

use crate::app::AppState;
use crate::error::{AniError, Result};

use super::play_native_record::Watch;

/// How many unsaved watches a history keeps; past that the oldest goes.
/// A renderer gives up on a watch within a minute, so more would be
/// tokens nobody sends back.
const KEPT: usize = 32;

/// A handoff's watch as it is recorded: the row, the Kitsu id and the
/// card it records with, and the moment its first try was made.
#[derive(Debug, Clone)]
pub(crate) struct Unsaved {
    pub(crate) watch: Watch,
    pub(crate) kitsu_id: Option<String>,
    pub(crate) card: Option<String>,
    /// When the watch was asked for.
    pub(crate) asked: crate::history::guard::WatchAsked,
}

/// One history's unsaved watches, oldest first, the tokens of those
/// recorded since, newest last, and the next number.
#[derive(Default)]
struct Kept {
    next: u64,
    watches: VecDeque<(String, Unsaved)>,
    recorded: VecDeque<String>,
}

static UNSAVED: Mutex<BTreeMap<PathBuf, Kept>> = Mutex::new(BTreeMap::new());

/// This process's part of every token.
fn process() -> &'static str {
    static PROCESS: OnceLock<String> = OnceLock::new();
    PROCESS.get_or_init(|| format!("{:x}", crate::history::now_ms()))
}

fn with_kept<T>(path: &Path, work: impl FnOnce(&mut Kept) -> T) -> T {
    let mut all = UNSAVED.lock().unwrap_or_else(PoisonError::into_inner);
    work(all.entry(path.to_path_buf()).or_default())
}

/// Keep `unsaved` for the history at `path`; the token it is sent back
/// under.
pub(crate) fn keep(path: &Path, unsaved: Unsaved) -> String {
    with_kept(path, |kept| {
        kept.next += 1;
        let token = format!("{}-{}", process(), kept.next);
        kept.watches.push_back((token.clone(), unsaved));
        while kept.watches.len() > KEPT {
            kept.watches.pop_front();
        }
        token
    })
}

fn find(path: &Path, token: &str) -> Option<Unsaved> {
    with_kept(path, |kept| {
        kept.watches
            .iter()
            .find(|(t, _)| t == token)
            .map(|(_, unsaved)| unsaved.clone())
    })
}

/// Forget the watch `token`, recorded: sent again — a try whose answer
/// was lost — it answers that it is saved.
fn forget(path: &Path, token: &str) {
    with_kept(path, |kept| {
        kept.watches.retain(|(t, _)| t != token);
        kept.recorded.push_back(token.to_owned());
        while kept.recorded.len() > KEPT {
            kept.recorded.pop_front();
        }
    });
}

/// Whether the watch `token` was recorded, as far as the history at
/// `path` remembers.
fn recorded(path: &Path, token: &str) -> bool {
    with_kept(path, |kept| kept.recorded.iter().any(|t| t == token))
}

/// Try the unsaved watch `token` again. A removal of the show or a
/// clear of the history since its handoff stands over it, and so does a
/// watch of its row on the file from after the moment the try asks
/// from: the handoff's, or `asked_at` when the renderer gives a later
/// one — an older watch of the show it saw land after the handoff,
/// which is no newer watch. Recorded — or stood over — it is forgotten,
/// and sent again it answers saved.
///
/// # Errors
/// [`AniError::PlayNotOnRecord`] for a token this process neither keeps
/// nor recorded; the history's error for a write it refused again, the
/// watch kept for another try.
pub(crate) async fn retry(state: &AppState, token: &str, asked_at: Option<i64>) -> Result<()> {
    let path = &state.history_path;
    let Some(unsaved) = find(path, token) else {
        if recorded(path, token) {
            return Ok(());
        }
        return Err(AniError::PlayNotOnRecord);
    };
    // The try's own request begins before the removal is looked at, so
    // a removal after the look still stands over the write.
    let begun = crate::history::guard::epoch(path);
    let since_handoff = crate::history::guard::Asked {
        begun: unsaved.asked.begun,
        page: unsaved
            .kitsu_id
            .as_deref()
            .and_then(crate::history::kitsu_id_in),
    };
    let removed = crate::history::guard::hold(path, |held| {
        held.removed_since(since_handoff, &unsaved.watch.show_id)
    });
    if !removed {
        super::play_native_record::try_record_watch_requested_at(
            state,
            &unsaved.watch,
            unsaved.kitsu_id.as_deref(),
            crate::history::guard::WatchAsked {
                begun,
                at_ms: asked_at.map_or(unsaved.asked.at_ms, |at| at.max(unsaved.asked.at_ms)),
            },
            unsaved.card.as_deref(),
        )
        .await?;
    }
    forget(path, token);
    Ok(())
}

#[cfg(test)]
#[path = "unsaved_watch_test.rs"]
mod tests;
