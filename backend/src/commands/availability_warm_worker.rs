//! The warm queue's one worker.

use std::sync::Arc;

use super::{row_of, WarmQueue};
use crate::app::AppState;
use crate::commands::availability::{
    has_usable_row, schedule_seed_ids, warm_backoff, AvailabilityArgs,
};
use crate::commands::availability_flight::check_shared;

/// Start the queue's worker, counted as background AniList traffic.
pub(super) fn spawn(queue: WarmQueue, state: Arc<AppState>) {
    let worker = Worker {
        queue,
        walking: None,
        stopped: false,
    };
    tokio::spawn(crate::meta::anilist_gate::in_background(worker.run(state)));
}

/// The queue's one worker.
struct Worker {
    queue: WarmQueue,
    /// The row being walked, so a worker that unwinds lets go of it.
    walking: Option<String>,
    stopped: bool,
}

impl Worker {
    async fn run(mut self, state: Arc<AppState>) {
        while let Some((seed, args)) = self.queue.next() {
            self.walking = row_of(&args);
            seed_reads(&state, &seed, None).await;
            warm_one(&state, args).await;
            if let Some(row) = self.walking.take() {
                self.queue.walked(&row);
            }
        }
        self.stopped = true;
    }
}

impl Drop for Worker {
    /// A worker unwinding from a panic hands the queue back, so the
    /// next push starts another rather than finding it worked forever.
    fn drop(&mut self) {
        if self.stopped {
            return;
        }
        if let Some(row) = self.walking.take() {
            self.queue.walked(&row);
        }
        let mut queue = self.queue.queue();
        queue.working = false;
        self.queue.busy.send_replace(false);
    }
}

/// Ask AniList, in as few requests as it allows, for what the checks of
/// `items` — everything handed in since the last seed — will read one
/// show at a time: one request per id space for their airing rows, so
/// each probe's per-show seed is a cache hit (see `schedule_seed_ids`),
/// and in the video sources' mode one page per fifty for which media
/// record their MyAnimeList ids, which each card's check reads for its
/// show's filing. `anilist_base` is AniList's endpoint, `None` outside
/// tests.
pub(super) async fn seed_reads(
    state: &Arc<AppState>,
    items: &[AvailabilityArgs],
    anilist_base: Option<&str>,
) {
    let seed_ids = schedule_seed_ids(state, items);
    crate::commands::airing::seed_airing_rows_batch(state, &seed_ids, anilist_base).await;
    if !matches!(
        crate::offer::mode::of(state).await,
        crate::offer::Mode::Sources(_)
    ) {
        return;
    }
    let mut shows: Vec<&str> = Vec::new();
    for args in items {
        if let Some(id) = args
            .kitsu_id
            .as_deref()
            .and_then(|raw| crate::kitsu_id::require(raw).ok())
        {
            if !shows.contains(&id) {
                shows.push(id);
            }
        }
    }
    crate::commands::anilist_ids::keep_recordings(state, &shows, anilist_base).await;
}

/// Probe one item, unless its row is already one the readers serve,
/// then pace. In the video sources' mode, check it as a card.
async fn warm_one(state: &Arc<AppState>, mut args: AvailabilityArgs) {
    let mode = if args.mode == "dub" { "dub" } else { "sub" };
    let Some(id) = args.kitsu_id.clone().filter(|id| !id.is_empty()) else {
        return;
    };
    // In the video sources' mode the row is checked as a card is: the
    // sources in turn, each answering from what it kept where that
    // settles it, and each site asked at its pace for cards, so the
    // worker adds no pause of its own.
    if let crate::offer::Mode::Sources(on) = crate::offer::mode::of(state).await {
        args.background = true;
        crate::offer::card::check(state, on, &args).await;
        return;
    }
    // Skip entries whose fresh row the readers would serve — the same
    // rule the probe and the batch read apply, so a negative row
    // nobody stands behind is a miss here as it is there.
    if has_usable_row(state, &id, mode) {
        return;
    }
    // Warm probes are background by definition — enforce it
    // server-side regardless of what the caller sent, so the scraper
    // gate paces them and skips them while its breaker is open.
    args.background = true;
    let outcome = check_shared(state, args).await;
    let backoff = warm_backoff(&outcome);
    if let Err(crate::error::AniError::RateLimited {
        retry_after_secs, ..
    }) = &outcome
    {
        tracing::info!(
            retry_after_secs = ?retry_after_secs,
            wait = ?backoff,
            "availability warm: provider rate limited; backing off",
        );
    }
    tokio::time::sleep(backoff).await;
}

#[cfg(test)]
#[path = "availability_warm_seed_test.rs"]
mod seed_tests;
