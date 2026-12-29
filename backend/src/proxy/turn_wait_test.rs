//! The host's time told apart from the turns its requests wait,
//! mounted by `#[path]` beside the module.

use super::*;
use proptest::prelude::*;

const LIMIT: Duration = Duration::from_secs(10);

/// A turn of `wait` at the host's budget, as a request waits it.
async fn turn(wait: Duration) {
    waited(tokio::time::sleep(wait)).await;
}

/// The host's own time: `took`, answering.
async fn host(took: Duration) {
    tokio::time::sleep(took).await;
}

#[tokio::test(start_paused = true)]
async fn turns_waited_past_the_limit_are_not_the_hosts_time() {
    // Eight requests behind a spent budget, each waiting a refill and
    // answered at once: twelve seconds, nearly all of them turns.
    let mut clock = HostClock::new(LIMIT);
    let work = async {
        for _ in 0..8 {
            turn(Duration::from_millis(1500)).await;
            host(Duration::from_millis(10)).await;
        }
        "read"
    };
    assert_eq!(clock.within(work).await, Some("read"));
}

#[tokio::test(start_paused = true)]
async fn the_hosts_own_time_past_the_limit_ends_the_work() {
    let mut clock = HostClock::new(LIMIT);
    let started = Instant::now();
    let work = async {
        turn(Duration::from_secs(5)).await;
        host(Duration::from_secs(11)).await;
    };
    assert_eq!(clock.within(work).await, None);
    // Cut once the host had its ten seconds, past the five of turns.
    assert_eq!(started.elapsed(), Duration::from_secs(15));
}

#[tokio::test(start_paused = true)]
async fn turns_waited_side_by_side_count_once() {
    // Two requests waiting together for three seconds, then the host's
    // own eight: eleven seconds, eight of them the host's.
    let mut clock = HostClock::new(LIMIT);
    let work = async {
        tokio::join!(turn(Duration::from_secs(3)), turn(Duration::from_secs(3)));
        host(Duration::from_secs(8)).await;
    };
    assert_eq!(clock.within(work).await, Some(()));
    // Counted twice, the turns would leave the host eleven and a half
    // seconds of its own within the limit.
    let mut clock = HostClock::new(LIMIT);
    let work = async {
        tokio::join!(turn(Duration::from_secs(3)), turn(Duration::from_secs(3)));
        host(Duration::from_millis(11_500)).await;
    };
    assert_eq!(clock.within(work).await, None);
}

#[tokio::test(start_paused = true)]
async fn what_one_piece_of_work_took_is_gone_from_the_next() {
    let mut clock = HostClock::new(LIMIT);
    assert_eq!(clock.within(turn(Duration::from_secs(6))).await, Some(()));
    assert_eq!(clock.within(host(Duration::from_secs(6))).await, Some(()));
    assert_eq!(clock.within(host(Duration::from_secs(6))).await, None);
}

/// `work`, counting each time it is polled in `polls`.
async fn counted<F: std::future::Future>(polls: &std::cell::Cell<u32>, work: F) -> F::Output {
    let mut work = std::pin::pin!(work);
    std::future::poll_fn(|cx| {
        polls.set(polls.get() + 1);
        work.as_mut().poll(cx)
    })
    .await
}

#[tokio::test(start_paused = true)]
async fn a_long_turn_near_the_end_of_the_hosts_time_wakes_the_clock_seldom() {
    // Ten milliseconds of the host's time left, then a minute's turn:
    // the clock wakes while the turn lasts, but not every time what is
    // left of the host's time would run out were the turn its.
    let mut clock = HostClock::new(LIMIT);
    assert_eq!(
        clock.within(host(LIMIT - Duration::from_millis(10))).await,
        Some(())
    );
    let polls = std::cell::Cell::new(0);
    let work = counted(&polls, turn(Duration::from_secs(60)));
    assert_eq!(clock.within(work).await, Some(()));
    // Each wake polls the work twice. Woken each time ten milliseconds
    // would run out, it is polled twelve thousand times in the minute.
    assert!(polls.get() <= 2_500, "{} polls", polls.get());
}

#[tokio::test]
async fn a_turn_outside_any_clock_is_only_waited() {
    assert_eq!(waited(async { 7 }).await, 7);
}

/// The time at least one of `waits`, each a start and a length from a
/// common origin, covers.
fn covered(waits: &[(u64, u64)]) -> u64 {
    let end = waits.iter().map(|&(at, long)| at + long).max().unwrap_or(0);
    (0..end)
        .filter(|&t| waits.iter().any(|&(at, long)| at <= t && t < at + long))
        .count() as u64
}

proptest! {
    #[test]
    fn waiting_counts_the_time_any_turn_was_waited(
        waits in prop::collection::vec((0u64..200, 1u64..200), 0..8)
    ) {
        let origin = Instant::now();
        let at = |ms: u64| origin + Duration::from_millis(ms);
        // Each turn entered at its start and left at its end, in the
        // order they happen, a turn left before one entered at once.
        let mut events: Vec<(u64, bool)> = waits
            .iter()
            .flat_map(|&(start, long)| [(start, true), (start + long, false)])
            .collect();
        events.sort_by_key(|&(ms, entered)| (ms, entered));
        let waiting = events.iter().fold(Waiting::default(), |waiting, &(ms, entered)| {
            if entered { waiting.entered(at(ms)) } else { waiting.left(at(ms)) }
        });
        let end = events.last().map_or(0, |&(ms, _)| ms);
        prop_assert_eq!(waiting.waited_by(at(end)), Duration::from_millis(covered(&waits)));
        prop_assert_eq!(waiting.waited_by(at(end + 50)), Duration::from_millis(covered(&waits)));
    }

    #[test]
    fn a_turn_still_waited_counts_up_to_now(
        before in 0u64..100,
        long in 0u64..100
    ) {
        let origin = Instant::now();
        let at = |ms: u64| origin + Duration::from_millis(ms);
        let waiting = Waiting::default().entered(at(before));
        prop_assert_eq!(waiting.waited_by(at(before + long)), Duration::from_millis(long));
    }
}
