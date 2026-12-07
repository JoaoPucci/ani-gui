//! The wait the franchise page's answer gives the read of its lead's
//! artwork ([`within`]): no longer than the cap, with the read left to
//! run to its end past it.
//!
//! Every case runs on a paused clock, which moves only to the next
//! timer: a read here is a timer, so each case takes exactly the time
//! it names on tokio's clock and none on the machine's.

use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::Duration;

use proptest::prelude::*;
use tokio::time::Instant;

use super::within;

const CAP: Duration = Duration::from_secs(1);

/// Tokio's timers fire on millisecond ticks, rounded up from the
/// instant they were set.
const TICK: Duration = Duration::from_millis(2);

/// A read that answers `answer` after `takes`, and says so in `ended`.
async fn read(takes: Duration, answer: u32, ended: Arc<AtomicBool>) -> u32 {
    tokio::time::sleep(takes).await;
    ended.store(true, Ordering::SeqCst);
    answer
}

/// Set when the read holding it is dropped: ended, or cancelled.
struct Dropped(Arc<AtomicBool>);

impl Drop for Dropped {
    fn drop(&mut self) {
        self.0.store(true, Ordering::SeqCst);
    }
}

/// `within`, bounded a second time so a wait with no cap fails by name
/// instead of waiting on a read that never ends.
async fn waited<T: Send + 'static>(
    cap: Duration,
    read: impl std::future::Future<Output = T> + Send + 'static,
) -> Option<T> {
    tokio::time::timeout(cap * 10, within(cap, read))
        .await
        .expect("the wait ends at its cap")
}

#[tokio::test(start_paused = true)]
async fn a_read_inside_the_cap_is_the_answer_as_soon_as_it_is_in() {
    let began = Instant::now();
    let ended = Arc::new(AtomicBool::new(false));
    let got = waited(CAP, read(CAP / 4, 7, Arc::clone(&ended))).await;
    assert_eq!(got, Some(7));
    assert!(began.elapsed() <= CAP / 4 + TICK, "{:?}", began.elapsed());
}

#[tokio::test(start_paused = true)]
async fn a_read_past_the_cap_is_not_waited_for_and_runs_to_its_end() {
    let began = Instant::now();
    let ended = Arc::new(AtomicBool::new(false));
    let got = waited(CAP, read(CAP * 5, 7, Arc::clone(&ended))).await;
    assert_eq!(got, None, "the answer goes out without the read");
    assert!(began.elapsed() >= CAP, "{:?}", began.elapsed());
    assert!(began.elapsed() <= CAP + TICK, "{:?}", began.elapsed());
    assert!(!ended.load(Ordering::SeqCst), "the read is still out");

    // The read is a task of its own: it ends when it would have.
    tokio::time::sleep_until(began + CAP * 5 + TICK).await;
    assert!(ended.load(Ordering::SeqCst), "the read ran to its end");
}

#[tokio::test(start_paused = true)]
async fn a_read_that_never_answers_holds_the_answer_no_longer_than_the_cap() {
    let began = Instant::now();
    let started = Arc::new(AtomicUsize::new(0));
    let count = Arc::clone(&started);
    let got: Option<u32> = waited(CAP, async move {
        count.fetch_add(1, Ordering::SeqCst);
        std::future::pending().await
    })
    .await;
    assert_eq!(got, None);
    assert!(began.elapsed() <= CAP + TICK, "{:?}", began.elapsed());

    // Nothing starts it a second time.
    tokio::time::sleep(CAP * 100).await;
    assert_eq!(started.load(Ordering::SeqCst), 1);
}

#[tokio::test(start_paused = true)]
async fn a_read_that_panics_is_no_answer() {
    let got: Option<u32> = waited(CAP, async { panic!("the read broke") }).await;
    assert_eq!(got, None);
}

/// The read left running is a task on the runtime: it is cancelled
/// when the runtime goes, as the backend's does when the app closes.
#[test]
fn a_read_still_out_is_cancelled_with_the_runtime() {
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_time()
        .start_paused(true)
        .build()
        .expect("runtime");
    let cancelled = Arc::new(AtomicBool::new(false));
    let held = Dropped(Arc::clone(&cancelled));
    let got: Option<u32> = runtime.block_on(waited(CAP, async move {
        let _held = held;
        std::future::pending().await
    }));
    assert_eq!(got, None);
    assert!(!cancelled.load(Ordering::SeqCst), "the read is still out");

    drop(runtime);
    assert!(cancelled.load(Ordering::SeqCst), "the read went with it");
}

proptest! {
    /// For any cap and any read: the read's answer when it is in before
    /// the cap, none at the cap otherwise, and the read ended either way
    /// by the time it takes.
    #[test]
    fn the_wait_is_the_shorter_of_the_read_and_the_cap(
        cap_ms in 1u64..5_000,
        takes_ms in 1u64..10_000,
    ) {
        prop_assume!(cap_ms.abs_diff(takes_ms) > 2);
        let (cap, takes) = (Duration::from_millis(cap_ms), Duration::from_millis(takes_ms));
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_time()
            .start_paused(true)
            .build()
            .expect("runtime");
        let (got, waited_for, ended_at_cap, ended) = runtime.block_on(async {
            let began = Instant::now();
            let ended = Arc::new(AtomicBool::new(false));
            let got = waited(cap, read(takes, 7, Arc::clone(&ended))).await;
            let waited_for = began.elapsed();
            let ended_at_cap = ended.load(Ordering::SeqCst);
            tokio::time::sleep_until(began + takes + TICK).await;
            (got, waited_for, ended_at_cap, ended.load(Ordering::SeqCst))
        });
        let inside = takes < cap;
        prop_assert_eq!(got, inside.then_some(7));
        prop_assert_eq!(ended_at_cap, inside);
        prop_assert!(waited_for >= takes.min(cap));
        prop_assert!(waited_for <= takes.min(cap) + TICK, "{:?}", waited_for);
        prop_assert!(ended, "the read ran to its end");
    }
}
