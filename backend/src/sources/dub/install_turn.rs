//! The record's reads and writes for the play and the check's task:
//! on the blocking pool, never on the runtime's threads, one at a time
//! in the order asked. Split from `install.rs` for the per-file
//! complexity bar.

use std::path::{Path, PathBuf};

use super::{count_kept_drawing, record, under_full_check_setting_aside, Found};
use crate::sources::SourceId;

/// [`under_full_check_setting_aside`], read off the runtime's threads,
/// after every change asked for before it ([`in_turn`]): what a play
/// reads.
pub async fn under_full_check_in_turn(state_dir: PathBuf, id: SourceId) -> Option<u64> {
    in_turn(&state_dir.clone(), move || {
        under_full_check_setting_aside(&state_dir, id)
    })
    .await
    .flatten()
}

/// Count a file's first watched play from `id`, and say whether it is
/// sampled; `None` when the count could not be kept. The offset is
/// drawn from the thread's random source. Written off the runtime's
/// threads, after every change asked for before it ([`in_turn`]).
pub async fn counted(state_dir: PathBuf, id: SourceId) -> Option<bool> {
    counted_kept_drawing(state_dir, id, rand::random::<u64>).await
}

/// [`counted`], drawing the offset with `draw`, and a count not kept
/// read as not sampled.
pub async fn counted_drawing(
    state_dir: PathBuf,
    id: SourceId,
    draw: impl FnOnce() -> u64 + Send + 'static,
) -> bool {
    counted_kept_drawing(state_dir, id, draw)
        .await
        .unwrap_or(false)
}

/// [`counted`], drawing the offset with `draw`.
pub async fn counted_kept_drawing(
    state_dir: PathBuf,
    id: SourceId,
    draw: impl FnOnce() -> u64 + Send + 'static,
) -> Option<bool> {
    in_turn(&state_dir.clone(), move || {
        count_kept_drawing(&state_dir, id, draw)
    })
    .await
    .flatten()
}

/// Keep what a sampled check of `id` found, off the runtime's threads,
/// after every change asked for before it ([`in_turn`]).
pub async fn recorded(state_dir: PathBuf, id: SourceId, found: Found) {
    in_turn(&state_dir.clone(), move || record(&state_dir, id, found)).await;
}

/// The order changes to each record were asked for in, by its state
/// directory: one record per install, and one per test's scratch
/// directory.
static TURNS: std::sync::LazyLock<
    std::sync::Mutex<std::collections::HashMap<PathBuf, std::sync::Arc<tokio::sync::Mutex<()>>>>,
> = std::sync::LazyLock::new(std::sync::Mutex::default);

/// `work` on the record in `state_dir`, run on the blocking pool once
/// every change asked for before it has been made: the record's lock
/// hands its turns out first come, first served, so two counts of one
/// source are kept in the order they were asked for. `None` when
/// `work` panicked.
async fn in_turn<T: Send + 'static>(
    state_dir: &Path,
    work: impl FnOnce() -> T + Send + 'static,
) -> Option<T> {
    let turns = std::sync::Arc::clone(
        TURNS
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .entry(state_dir.to_path_buf())
            .or_default(),
    );
    let _turn = turns.lock().await;
    tokio::task::spawn_blocking(work).await.ok()
}
