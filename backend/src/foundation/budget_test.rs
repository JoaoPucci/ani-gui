//! The catalogue's read shares one budget between its two parts.
//!
//! The parts here are sleeps on a paused clock, so the times are
//! exact but for the timer's own millisecond.

use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use tokio::time::{sleep, Instant};

use super::*;

const SECOND: Duration = Duration::from_secs(1);

/// A part that takes `long`, counted from when it begins. A sleep
/// made ahead would count from when it was made.
async fn nap(long: Duration) {
    sleep(long).await;
}

/// Whether `elapsed` is `expected`, give or take the timer's
/// millisecond.
fn took(elapsed: Duration, expected: Duration) -> bool {
    elapsed >= expected && elapsed <= expected + Duration::from_millis(2)
}

#[tokio::test(start_paused = true)]
async fn the_second_part_has_only_what_the_first_left_of_the_budget() {
    let started = Instant::now();
    let read = within(
        10 * SECOND,
        async {
            sleep(6 * SECOND).await;
            "placed"
        },
        nap(30 * SECOND),
    )
    .await;
    // Cut at ten seconds, not at sixteen: the second part does not
    // get a budget of its own.
    assert_eq!(read, Some(("placed", false)));
    assert!(
        took(started.elapsed(), 10 * SECOND),
        "{:?}",
        started.elapsed()
    );
}

#[tokio::test(start_paused = true)]
async fn a_first_part_past_the_budget_is_cut_and_the_second_never_starts() {
    let started = Instant::now();
    let begun = AtomicBool::new(false);
    let read = within(
        10 * SECOND,
        async {
            sleep(30 * SECOND).await;
            "placed"
        },
        async {
            begun.store(true, Ordering::SeqCst);
        },
    )
    .await;
    assert_eq!(read, None);
    assert!(
        took(started.elapsed(), 10 * SECOND),
        "{:?}",
        started.elapsed()
    );
    assert!(!begun.load(Ordering::SeqCst));
}

#[tokio::test(start_paused = true)]
async fn two_parts_inside_the_budget_both_finish_and_nothing_waits_it_out() {
    let started = Instant::now();
    let read = within(
        10 * SECOND,
        async {
            sleep(3 * SECOND).await;
            "placed"
        },
        nap(4 * SECOND),
    )
    .await;
    assert_eq!(read, Some(("placed", true)));
    assert!(
        took(started.elapsed(), 7 * SECOND),
        "{:?}",
        started.elapsed()
    );
}

#[test]
fn the_catalogues_read_has_ten_seconds() {
    assert_eq!(BUDGET, 10 * SECOND);
}
