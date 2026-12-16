//! The host budget's pure core and its admission, mounted by `#[path]`
//! beside the module.

use super::*;
use proptest::prelude::*;

#[test]
fn a_burst_is_served_without_waiting_and_the_next_request_waits_a_refill() {
    let now = Instant::now();
    let mut bucket = Bucket::full(SEGMENT_BURST, now);
    for _ in 0..SEGMENT_BURST {
        assert_eq!(take(&mut bucket, now, SEGMENT_BURST, SEGMENT_REFILL), None);
    }
    let wait = take(&mut bucket, now, SEGMENT_BURST, SEGMENT_REFILL).expect("the burst is spent");
    assert!(
        wait >= SEGMENT_REFILL && wait <= SEGMENT_REFILL + Duration::from_millis(2),
        "{wait:?}"
    );
}

#[test]
fn waiting_the_returned_time_yields_a_token() {
    let now = Instant::now();
    let mut bucket = Bucket::full(SEGMENT_BURST, now);
    for _ in 0..SEGMENT_BURST {
        take(&mut bucket, now, SEGMENT_BURST, SEGMENT_REFILL);
    }
    let wait = take(&mut bucket, now, SEGMENT_BURST, SEGMENT_REFILL).expect("spent");
    assert_eq!(
        take(&mut bucket, now + wait, SEGMENT_BURST, SEGMENT_REFILL),
        None,
        "the token promised for then is there"
    );
}

#[test]
fn an_idle_bucket_refills_to_the_burst_and_no_further() {
    let now = Instant::now();
    let mut bucket = Bucket::full(SEGMENT_BURST, now);
    for _ in 0..SEGMENT_BURST {
        take(&mut bucket, now, SEGMENT_BURST, SEGMENT_REFILL);
    }
    let later = now + Duration::from_secs(600);
    for _ in 0..SEGMENT_BURST {
        assert_eq!(
            take(&mut bucket, later, SEGMENT_BURST, SEGMENT_REFILL),
            None
        );
    }
    assert!(
        take(&mut bucket, later, SEGMENT_BURST, SEGMENT_REFILL).is_some(),
        "ten idle minutes buy one burst, not more"
    );
}

proptest! {
    #[test]
    fn tokens_stay_within_the_burst_and_no_wait_exceeds_a_refill(
        gaps in proptest::collection::vec(0u64..4000, 1..200)
    ) {
        let mut now = Instant::now();
        let mut bucket = Bucket::full(SEGMENT_BURST, now);
        for gap in gaps {
            now += Duration::from_millis(gap);
            let wait = take(&mut bucket, now, SEGMENT_BURST, SEGMENT_REFILL);
            prop_assert!(bucket.tokens() >= 0.0);
            prop_assert!(bucket.tokens() <= f64::from(SEGMENT_BURST));
            if let Some(wait) = wait {
                prop_assert!(wait <= SEGMENT_REFILL + Duration::from_millis(1));
            }
        }
    }
}

#[tokio::test(start_paused = true)]
async fn the_budget_admits_a_burst_at_once_and_the_next_after_a_refill() {
    let budget = HostBudget::new(3, Duration::from_secs(1));
    let start = Instant::now();
    for _ in 0..3 {
        budget.admit("cdn.example:443").await;
    }
    assert_eq!(Instant::now(), start, "the burst waits for nothing");
    budget.admit("cdn.example:443").await;
    assert!(
        Instant::now() - start >= Duration::from_secs(1),
        "the fourth waited a refill"
    );
    // Another host has a burst of its own.
    let before = Instant::now();
    budget.admit("other.example:443").await;
    assert_eq!(Instant::now(), before);
}

#[test]
fn the_key_is_host_and_port() {
    let a = Url::parse("https://cdn.example/a/seg.ts").expect("url");
    let b = Url::parse("https://cdn.example:8443/b/seg.ts").expect("url");
    let c = Url::parse("http://127.0.0.1:4001/seg.ts").expect("url");
    let d = Url::parse("http://127.0.0.1:4002/seg.ts").expect("url");
    assert_eq!(host_key(&a), "cdn.example:443");
    assert_ne!(host_key(&a), host_key(&b));
    assert_ne!(
        host_key(&c),
        host_key(&d),
        "two servers on one machine are two budgets"
    );
}

proptest! {
    #[test]
    fn the_key_is_the_url_host_and_its_port_and_nothing_else(
        // Labels without hyphens: the url crate refuses some hyphenated
        // ones (an `xn--` prefix) as invalid international names.
        host in "[a-z][a-z0-9]{0,12}(\\.[a-z][a-z0-9]{0,12}){0,3}",
        port in 1u16..=65535,
        https in proptest::bool::ANY,
        path in "/[a-z0-9/._-]{0,40}",
    ) {
        let scheme = if https { "https" } else { "http" };
        let explicit = Url::parse(&format!("{scheme}://{host}:{port}{path}")).expect("url");
        prop_assert_eq!(host_key(&explicit), format!("{host}:{port}"));
        let implied = Url::parse(&format!("{scheme}://{host}{path}")).expect("url");
        prop_assert_eq!(host_key(&implied), format!("{host}:{}", if https { 443 } else { 80 }));
        let other_path = Url::parse(&format!("{scheme}://{host}:{port}/elsewhere")).expect("url");
        prop_assert_eq!(host_key(&explicit), host_key(&other_path));
    }
}

/// A request that finds the burst spent waits for the next token, and
/// one arriving just as that token matures — before the waiter's own
/// sleep is over — must not take it: waiters are served in the order
/// they arrived, so a few requests arriving at once beside a download
/// cannot keep taking the tokens ahead of the player's request that
/// has waited longest.
#[tokio::test(start_paused = true)]
async fn a_token_goes_to_the_waiter_that_has_waited_for_it() {
    let budget = Arc::new(HostBudget::new(1, Duration::from_millis(500)));
    budget.admit("cdn.example:443").await;
    let order = Arc::new(Mutex::new(Vec::new()));
    let waiter = |i: u8| {
        let budget = Arc::clone(&budget);
        let order = Arc::clone(&order);
        tokio::spawn(async move {
            budget.admit("cdn.example:443").await;
            order.lock().unwrap_or_else(|e| e.into_inner()).push(i);
        })
    };
    let first = waiter(0);
    // The token matures at the refill; the first waiter wakes a shade
    // after it, and the second arrives in between.
    tokio::time::sleep(Duration::from_millis(500)).await;
    let second = waiter(1);
    first.await.expect("first waiter");
    second.await.expect("second waiter");
    assert_eq!(
        *order.lock().unwrap_or_else(|e| e.into_inner()),
        vec![0, 1],
        "the token went to the request that waited for it"
    );
}

/// A background fetch never waits in the host's line: it takes a
/// token only when no one is waiting for one, so a player's request
/// that arrives after it is served first.
#[tokio::test(start_paused = true)]
async fn a_background_fetch_never_waits_ahead_of_the_player() {
    let budget = Arc::new(HostBudget::new(1, Duration::from_millis(500)));
    budget.admit("cdn.example:443").await;
    let order = Arc::new(Mutex::new(Vec::new()));
    let background = {
        let (budget, order) = (Arc::clone(&budget), Arc::clone(&order));
        tokio::spawn(async move {
            budget.admit_background("cdn.example:443").await;
            order
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .push("background");
        })
    };
    tokio::time::sleep(Duration::from_millis(10)).await;
    let player = {
        let (budget, order) = (Arc::clone(&budget), Arc::clone(&order));
        tokio::spawn(async move {
            budget.admit("cdn.example:443").await;
            order
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .push("player");
        })
    };
    player.await.expect("player");
    background.await.expect("background");
    assert_eq!(
        *order.lock().unwrap_or_else(|e| e.into_inner()),
        vec!["player", "background"],
        "the player's request went first"
    );
}

/// With no one waiting, a background fetch waits for its token like
/// any other and is admitted.
#[tokio::test(start_paused = true)]
async fn a_background_fetch_alone_is_admitted_at_the_next_token() {
    let budget = HostBudget::new(1, Duration::from_millis(500));
    budget.admit("cdn.example:443").await;
    let start = tokio::time::Instant::now();
    budget.admit_background("cdn.example:443").await;
    let waited = start.elapsed();
    assert!(
        waited >= Duration::from_millis(500) && waited < Duration::from_millis(1000),
        "{waited:?}"
    );
}

/// A download running unpaced against a host — yt-dlp's sixteen
/// fragments at a time with nothing playing — sends its requests past
/// the budget, but the host counts them all the same. A player that
/// starts beside it gets what those requests leave of the burst, not a
/// full one: twenty more on top of sixteen is the refusal the budget
/// exists to prevent.
#[tokio::test(start_paused = true)]
async fn a_player_starting_beside_an_unpaced_download_gets_only_what_it_leaves() {
    let budget = HostBudget::fresh();
    let _run = budget.unpaced_run(16);
    for i in 0..4 {
        tokio::time::timeout(Duration::from_millis(1), budget.admit("cdn.example:443"))
            .await
            .unwrap_or_else(|_| panic!("request {i} is within what the download left"));
    }
    assert!(
        tokio::time::timeout(SEGMENT_REFILL / 2, budget.admit("cdn.example:443"))
            .await
            .is_err(),
        "the fifth waits for the refill"
    );
}

/// However many unpaced downloads run, the hold never takes a host's
/// last token: a fresh host still admits the player's first request.
#[tokio::test(start_paused = true)]
async fn the_players_first_request_is_admitted_beside_any_number_of_unpaced_downloads() {
    let budget = HostBudget::fresh();
    let _a = budget.unpaced_run(16);
    let _b = budget.unpaced_run(16);
    tokio::time::timeout(Duration::from_millis(1), budget.admit("cdn.example:443"))
        .await
        .expect("the first request is admitted");
}

/// An unpaced download's fragments go wherever its playlists send
/// them — a segment host, an edge a redirect lands on — which the app
/// does not see. So the hold covers every host the player fetches
/// from while the download runs, not only the stream's own.
#[tokio::test(start_paused = true)]
async fn the_hold_covers_every_host_while_an_unpaced_download_runs() {
    let budget = HostBudget::fresh();
    let _run = budget.unpaced_run(16);
    for host in ["cdn.example:443", "edge.example:443"] {
        for _ in 0..4 {
            tokio::time::timeout(Duration::from_millis(1), budget.admit(host))
                .await
                .expect("within what the download left");
        }
        assert!(
            tokio::time::timeout(SEGMENT_REFILL / 2, budget.admit(host))
                .await
                .is_err(),
            "{host}: the fifth waits"
        );
    }
}

/// When the download ends, what its requests in flight left is where
/// a host's tokens stand — not that, less them again: a player that
/// already took what the hold left keeps the rest.
#[tokio::test(start_paused = true)]
async fn an_unpaced_download_ending_does_not_charge_its_requests_twice() {
    let budget = HostBudget::fresh();
    let run = budget.unpaced_run(16);
    budget.admit("cdn.example:443").await;
    drop(run);
    let left = budget.on_hand("cdn.example:443").expect("taken");
    assert!((left - 3.0).abs() < 1e-6, "{left}");
}

/// A host the player first fetches from just after an unpaced download
/// ended starts where the download left every host, and refills from
/// the moment it ended.
#[tokio::test(start_paused = true)]
async fn a_host_first_fetched_from_after_an_unpaced_download_starts_where_it_left_off() {
    let budget = HostBudget::fresh();
    drop(budget.unpaced_run(16));
    for _ in 0..4 {
        tokio::time::timeout(Duration::from_millis(1), budget.admit("seg.example:443"))
            .await
            .expect("within what the download left");
    }
    assert!(
        tokio::time::timeout(SEGMENT_REFILL / 2, budget.admit("seg.example:443"))
            .await
            .is_err(),
        "the fifth waits"
    );
}

/// A host fetched from before an unpaced download ran, and not since,
/// is held when the download ends like any other: it does not keep the
/// full burst the download's requests have spent.
#[tokio::test(start_paused = true)]
async fn a_host_fetched_from_before_an_unpaced_download_is_held_when_it_ends() {
    let budget = HostBudget::fresh();
    budget.admit("cdn.example:443").await;
    drop(budget.unpaced_run(16));
    let left = budget.on_hand("cdn.example:443").expect("fetched from");
    assert!((left - 4.0).abs() < 1e-6, "{left}");
}

/// Two unpaced downloads running together hold every host to what
/// their requests in flight leave between them, and the first to end
/// leaves every host there — a host fetched from before, and one not
/// fetched from yet — not where its own requests alone would have.
#[tokio::test(start_paused = true)]
async fn overlapping_unpaced_downloads_leave_every_host_where_both_held_it() {
    let budget = HostBudget::fresh();
    budget.admit("cdn.example:443").await;
    let first = budget.unpaced_run(8);
    let second = budget.unpaced_run(8);
    drop(first);
    drop(second);
    let left = budget.on_hand("cdn.example:443").expect("fetched from");
    assert!((left - 4.0).abs() < 1e-6, "fetched from before: {left}");
    for _ in 0..4 {
        tokio::time::timeout(Duration::from_millis(1), budget.admit("seg.example:443"))
            .await
            .expect("within what the downloads left");
    }
    assert!(
        tokio::time::timeout(SEGMENT_REFILL / 2, budget.admit("seg.example:443"))
            .await
            .is_err(),
        "a host not fetched from yet: the fifth waits"
    );
}

proptest! {
    /// Whatever the burst, the refill and the times between takes, a
    /// bucket holds between none and the burst, and no wait it names is
    /// longer than a refill.
    #[test]
    fn any_bucket_stays_within_its_burst_and_waits_at_most_a_refill(
        burst in 1u32..64,
        refill_ms in 1u64..10_000,
        gaps in proptest::collection::vec(0u64..20_000, 1..100),
    ) {
        let refill = Duration::from_millis(refill_ms);
        let mut now = Instant::now();
        let mut bucket = Bucket::full(burst, now);
        for gap in gaps {
            now += Duration::from_millis(gap);
            let wait = take(&mut bucket, now, burst, refill);
            prop_assert!(bucket.tokens() >= 0.0);
            prop_assert!(bucket.tokens() <= f64::from(burst));
            if let Some(wait) = wait {
                prop_assert!(wait <= refill + Duration::from_millis(1));
            }
        }
    }

    /// Holding a bucket tops it up by the time since it last was, as a
    /// take does, then caps it at the burst and at what it is held to —
    /// never adding more than the time bought, never below empty.
    #[test]
    fn a_hold_tops_up_then_caps_at_the_burst_and_the_hold(
        burst in 1u32..64,
        refill_ms in 1u64..10_000,
        start in 0.0f64..64.0,
        elapsed_ms in 0u64..600_000,
        most in 0u32..80,
    ) {
        let refill = Duration::from_millis(refill_ms);
        let then = Instant::now();
        let mut bucket = Bucket::full(burst, then);
        bucket.tokens = start.min(f64::from(burst));
        let before = bucket.tokens;
        let now = then + Duration::from_millis(elapsed_ms);
        unpaced::hold_to(&mut bucket, now, burst, refill, most);
        let topped = before + Duration::from_millis(elapsed_ms).as_secs_f64() / refill.as_secs_f64();
        let expected = topped.min(f64::from(burst)).min(f64::from(most));
        prop_assert!((bucket.tokens - expected).abs() < 1e-9, "{} vs {expected}", bucket.tokens);
        prop_assert!(bucket.tokens >= 0.0);
        prop_assert_eq!(bucket.refilled_at, now);
    }

    /// What a host is held to beside requests in flight is what they
    /// leave of the burst, never below one: at most the burst, less for
    /// more in flight, and one once they reach it.
    #[test]
    fn a_hold_leaves_what_the_requests_in_flight_leave_and_never_none(
        burst in 1u32..64,
        in_flight in 0u32..200,
    ) {
        let budget = HostBudget::new(burst, Duration::from_millis(1500));
        let held = budget.held_to(in_flight);
        prop_assert!((1..=burst).contains(&held));
        if in_flight < burst {
            prop_assert_eq!(held, burst - in_flight);
        } else {
            prop_assert_eq!(held, 1);
        }
        prop_assert!(budget.held_to(in_flight + 1) <= held);
    }
}

#[test]
fn background_traffic_leaves_the_reserve_in_the_bucket() {
    // Background traffic takes what the player is not using, never the
    // last tokens: with the reserve still in the bucket it waits, and
    // it waits exactly until one more token than the reserve is there.
    let now = Instant::now();
    let mut bucket = Bucket::full(SEGMENT_BURST, now);
    for _ in 0..(SEGMENT_BURST - BACKGROUND_RESERVE) {
        assert_eq!(
            take_leaving(
                &mut bucket,
                now,
                SEGMENT_BURST,
                SEGMENT_REFILL,
                BACKGROUND_RESERVE
            ),
            None
        );
    }
    let wait = take_leaving(
        &mut bucket,
        now,
        SEGMENT_BURST,
        SEGMENT_REFILL,
        BACKGROUND_RESERVE,
    )
    .expect("the reserve is not background traffic's");
    assert!(
        wait >= SEGMENT_REFILL && wait <= SEGMENT_REFILL + Duration::from_millis(2),
        "{wait:?}"
    );
    // The player still has the reserve.
    for _ in 0..BACKGROUND_RESERVE {
        assert_eq!(take(&mut bucket, now, SEGMENT_BURST, SEGMENT_REFILL), None);
    }
}

proptest! {
    /// Whatever the bucket holds and however long since it was last
    /// topped up, a background take that succeeds leaves at least the
    /// reserve behind.
    #[test]
    fn a_background_take_never_dips_into_the_reserve(
        spent in 0u32..=SEGMENT_BURST,
        elapsed_ms in 0u64..60_000,
        reserve in 0u32..SEGMENT_BURST,
    ) {
        let start = Instant::now();
        let mut bucket = Bucket::full(SEGMENT_BURST, start);
        for _ in 0..spent {
            let _ = take(&mut bucket, start, SEGMENT_BURST, SEGMENT_REFILL);
        }
        let now = start + Duration::from_millis(elapsed_ms);
        if take_leaving(&mut bucket, now, SEGMENT_BURST, SEGMENT_REFILL, reserve).is_none() {
            prop_assert!(bucket.tokens() >= f64::from(reserve));
        }
    }
}

/// The budget the app builds keeps the reserve: background traffic
/// takes the burst down to it, and the player's request after that is
/// served at once.
#[tokio::test(start_paused = true)]
async fn the_apps_budget_keeps_the_players_reserve_from_background_traffic() {
    let budget = HostBudget::fresh();
    for _ in 0..(SEGMENT_BURST - BACKGROUND_RESERVE) {
        budget.admit_background("cdn.example:443").await;
    }
    let start = tokio::time::Instant::now();
    for _ in 0..BACKGROUND_RESERVE {
        budget.admit("cdn.example:443").await;
    }
    assert_eq!(
        tokio::time::Instant::now(),
        start,
        "the reserve was the player's"
    );
}

/// Counts the tokens a player that keeps one request waiting at all
/// times and `background` concurrent background fetchers take at one
/// host over `span`.
async fn shares(budget: Arc<HostBudget>, background: usize, span: Duration) -> (usize, usize) {
    use std::sync::atomic::{AtomicUsize, Ordering};
    let player_tokens = Arc::new(AtomicUsize::new(0));
    let background_tokens = Arc::new(AtomicUsize::new(0));
    let mut tasks = Vec::new();
    {
        let (budget, count) = (Arc::clone(&budget), Arc::clone(&player_tokens));
        tasks.push(tokio::spawn(async move {
            loop {
                budget.admit("cdn.example:443").await;
                count.fetch_add(1, Ordering::SeqCst);
            }
        }));
    }
    tokio::time::sleep(Duration::from_millis(10)).await;
    for _ in 0..background {
        let (budget, count) = (Arc::clone(&budget), Arc::clone(&background_tokens));
        tasks.push(tokio::spawn(async move {
            loop {
                budget.admit_background("cdn.example:443").await;
                count.fetch_add(1, Ordering::SeqCst);
            }
        }));
    }
    tokio::time::sleep(span).await;
    for task in &tasks {
        task.abort();
    }
    (
        player_tokens.load(Ordering::SeqCst),
        background_tokens.load(Ordering::SeqCst),
    )
}

/// A player filling its buffer asks back to back, so the line is never
/// empty, and background traffic that only took unused tokens took
/// none for as long as the buffer filled — a download beside a player
/// that had just started, or just sought, stood still for a minute.
/// Background traffic waiting beside it is served at the next turn.
#[tokio::test(start_paused = true)]
async fn background_traffic_beside_a_waiting_player_is_served_at_the_next_turn() {
    let budget = Arc::new(HostBudget::new(1, Duration::from_millis(500)));
    budget.admit("cdn.example:443").await;
    let player = {
        let budget = Arc::clone(&budget);
        tokio::spawn(async move {
            loop {
                budget.admit("cdn.example:443").await;
            }
        })
    };
    tokio::time::sleep(Duration::from_millis(10)).await;
    let served = tokio::time::timeout(
        Duration::from_millis(500) * 3,
        budget.admit_background("cdn.example:443"),
    )
    .await;
    player.abort();
    assert!(served.is_ok(), "served after the player's next token");
}

/// While both wait, the player and background traffic take turns, and
/// however many background fetches are in flight they share the one
/// turn: a download running four fragments at once takes no more of
/// the host than one running one.
#[tokio::test(start_paused = true)]
async fn beside_a_waiting_player_background_traffic_takes_every_other_token() {
    for background in [1, 4] {
        let budget = Arc::new(HostBudget::new(1, Duration::from_millis(500)));
        budget.admit("cdn.example:443").await;
        let (player, taken) = shares(budget, background, Duration::from_secs(30)).await;
        assert!(
            taken > 0 && taken.abs_diff(player) <= 2,
            "{background} background fetchers: the player took {player}, background {taken}"
        );
    }
}

/// With no player request waiting, background traffic still leaves the
/// reserve: however many background fetches are in flight, a player
/// asking now and then is served at once.
#[tokio::test(start_paused = true)]
async fn many_background_fetches_leave_the_reserve_to_a_player_asking_now_and_then() {
    let budget = HostBudget::fresh();
    let fetchers: Vec<_> = (0..4)
        .map(|_| {
            let budget = Arc::clone(&budget);
            tokio::spawn(async move {
                loop {
                    budget.admit_background("cdn.example:443").await;
                }
            })
        })
        .collect();
    for request in 0..20 {
        tokio::time::sleep(Duration::from_secs(6)).await;
        let start = tokio::time::Instant::now();
        budget.admit("cdn.example:443").await;
        assert_eq!(
            start.elapsed(),
            Duration::ZERO,
            "the player's request {request} waited"
        );
    }
    for fetcher in &fetchers {
        fetcher.abort();
    }
}

/// A background fetch given up while it waits — its request dropped —
/// leaves no turn behind it: the player goes on at the refill rate.
#[tokio::test(start_paused = true)]
async fn a_background_fetch_given_up_while_waiting_holds_no_turn() {
    let budget = Arc::new(HostBudget::new(1, Duration::from_millis(500)));
    budget.admit("cdn.example:443").await;
    let player = {
        let budget = Arc::clone(&budget);
        tokio::spawn(async move {
            loop {
                budget.admit("cdn.example:443").await;
            }
        })
    };
    tokio::time::sleep(Duration::from_millis(10)).await;
    let _ = tokio::time::timeout(
        Duration::from_millis(700),
        budget.admit_background("cdn.example:443"),
    )
    .await;
    player.abort();
    let start = tokio::time::Instant::now();
    tokio::time::timeout(Duration::from_millis(1100), async {
        budget.admit("cdn.example:443").await;
        budget.admit("cdn.example:443").await;
    })
    .await
    .expect("two refills' worth of player requests in two refills");
    assert!(start.elapsed() >= Duration::from_millis(500));
}

/// The longest of `requests` player admissions at the host, the
/// player stepping out of the line for `between` after each — each
/// under a timeout well past any wait a turn allows, so a turn that
/// never comes fails the case instead of spinning it.
async fn player_waits(budget: &HostBudget, between: Duration, requests: usize) -> Duration {
    let mut longest = Duration::ZERO;
    for request in 0..requests {
        let start = tokio::time::Instant::now();
        tokio::time::timeout(SEGMENT_REFILL * 8, budget.admit("cdn.example:443"))
            .await
            .unwrap_or_else(|_| panic!("the player's request {request} was never admitted"));
        longest = longest.max(start.elapsed());
        // Out of the line while the segment transfers.
        tokio::time::sleep(between).await;
    }
    longest
}

/// Background fetchers that each take a token in turn and spend
/// `transfer` on it, as many as `count`.
fn background_fetchers(budget: &Arc<HostBudget>, count: usize) -> Vec<tokio::task::JoinHandle<()>> {
    (0..count)
        .map(|_| {
            let budget = Arc::clone(budget);
            tokio::spawn(async move {
                loop {
                    budget.admit_background("cdn.example:443").await;
                    tokio::time::sleep(Duration::from_millis(300)).await;
                }
            })
        })
        .collect()
}

/// hls.js loads one segment at a time, so between its requests the
/// player is out of the line, transferring. A background request owed
/// the next token must still collect it then, and not sleep through it
/// waiting for tokens above the reserve while the player, back in the
/// line, yields that token to it: however many background fetches are
/// in flight, a player's request is admitted within a couple of refills
/// and the two still share the host.
#[tokio::test(start_paused = true)]
async fn a_player_between_segments_never_waits_long_on_a_turn_it_gave_away() {
    use std::sync::atomic::{AtomicUsize, Ordering};
    for background in [1, 4] {
        let budget = HostBudget::fresh();
        let taken = Arc::new(AtomicUsize::new(0));
        let fetchers: Vec<_> = (0..background)
            .map(|_| {
                let (budget, taken) = (Arc::clone(&budget), Arc::clone(&taken));
                tokio::spawn(async move {
                    loop {
                        budget.admit_background("cdn.example:443").await;
                        taken.fetch_add(1, Ordering::SeqCst);
                        tokio::time::sleep(Duration::from_millis(300)).await;
                    }
                })
            })
            .collect();
        let longest = player_waits(&budget, Duration::from_millis(300), 60).await;
        for fetcher in &fetchers {
            fetcher.abort();
        }
        let taken = taken.load(Ordering::SeqCst);
        assert!(
            longest <= SEGMENT_REFILL * 2 + Duration::from_millis(100),
            "{background} background fetchers: a player request waited {longest:?}"
        );
        assert!(
            taken >= 40,
            "{background} background fetchers took {taken} beside the player's 60"
        );
    }
}

/// A token the player finds on hand gives no turn away: a background
/// request waiting for a token above the reserve keeps waiting when the
/// player takes one of the reserve without waiting.
#[tokio::test(start_paused = true)]
async fn a_token_the_player_found_on_hand_gives_no_turn_away() {
    let budget = HostBudget::fresh();
    for _ in 0..(SEGMENT_BURST - BACKGROUND_RESERVE) {
        budget.admit_background("cdn.example:443").await;
    }
    let background = {
        let budget = Arc::clone(&budget);
        tokio::spawn(async move { budget.admit_background("cdn.example:443").await })
    };
    tokio::time::sleep(Duration::from_millis(10)).await;
    budget.admit("cdn.example:443").await;
    // Past the background request's next look, a refill on: still
    // short of a token above the reserve.
    tokio::time::sleep(SEGMENT_REFILL + Duration::from_millis(100)).await;
    assert!(
        !background.is_finished(),
        "the background request took a turn the player never waited for"
    );
    background.abort();
}

/// Background requests take their turn one at a time: one given up
/// while it waits clears only its own turn, and the next in flight
/// takes the turn from there.
#[tokio::test(start_paused = true)]
async fn a_background_request_given_up_leaves_the_next_its_turn() {
    let budget = Arc::new(HostBudget::new(1, Duration::from_millis(500)));
    budget.admit("cdn.example:443").await;
    let player = {
        let budget = Arc::clone(&budget);
        tokio::spawn(async move {
            loop {
                budget.admit("cdn.example:443").await;
            }
        })
    };
    tokio::time::sleep(Duration::from_millis(10)).await;
    let first = {
        let budget = Arc::clone(&budget);
        tokio::spawn(async move { budget.admit_background("cdn.example:443").await })
    };
    tokio::time::sleep(Duration::from_millis(10)).await;
    let second = {
        let budget = Arc::clone(&budget);
        tokio::spawn(async move { budget.admit_background("cdn.example:443").await })
    };
    tokio::time::sleep(Duration::from_millis(10)).await;
    first.abort();
    let served = tokio::time::timeout(Duration::from_millis(500) * 3, second).await;
    player.abort();
    assert!(served.is_ok(), "the second background request got its turn");
}

/// A player asking faster than the refill keeps the bucket near empty,
/// and a background request whose wait above the reserve runs several
/// refills must still look again in time to take a turn the player
/// owes it: the player is never left yielding for longer than a couple
/// of refills.
#[tokio::test(start_paused = true)]
async fn a_player_asking_faster_than_the_refill_never_waits_long_beside_background_traffic() {
    let budget = HostBudget::fresh();
    let fetchers = background_fetchers(&budget, 4);
    let longest = player_waits(&budget, Duration::from_millis(1200), 200).await;
    for fetcher in &fetchers {
        fetcher.abort();
    }
    assert!(
        longest <= SEGMENT_REFILL * 2 + Duration::from_millis(100),
        "a player request waited {longest:?}"
    );
}

/// A player as hls.js runs one: it fills its buffer — a minute ahead
/// here; hls.js may go much further, up to several minutes for a
/// low-bitrate stream — one five-second segment at a time, then asks
/// once a segment's worth of playback, while four background fetches wait beside it. During
/// the fill no request waits more than a couple of refills; a minute
/// into steady play, once what it leaves of each refill has rebuilt the
/// reserve, it finds a token on hand every time, because a turn owed is
/// collected while it is between segments rather than coming due when
/// it asks.
#[tokio::test(start_paused = true)]
async fn a_player_filling_then_playing_steadily_beside_background_traffic() {
    let budget = HostBudget::fresh();
    let fetchers = background_fetchers(&budget, 4);
    let start = tokio::time::Instant::now();
    let mut buffered = Duration::ZERO;
    let (mut fill_longest, mut steady_longest) = (Duration::ZERO, Duration::ZERO);
    let mut steady_since = None;
    for _ in 0..120 {
        let ahead = buffered.saturating_sub(start.elapsed());
        let steady = ahead > Duration::from_secs(60);
        if steady {
            steady_since.get_or_insert_with(tokio::time::Instant::now);
            tokio::time::sleep(ahead - Duration::from_secs(60)).await;
        }
        let asked = tokio::time::Instant::now();
        tokio::time::timeout(SEGMENT_REFILL * 8, budget.admit("cdn.example:443"))
            .await
            .expect("the player's request was admitted");
        let waited = asked.elapsed();
        match steady_since {
            None => fill_longest = fill_longest.max(waited),
            Some(since) if asked - since > Duration::from_secs(60) => {
                steady_longest = steady_longest.max(waited);
            }
            Some(_) => {}
        }
        tokio::time::sleep(Duration::from_millis(300)).await;
        buffered += Duration::from_secs(5);
    }
    for fetcher in &fetchers {
        fetcher.abort();
    }
    assert!(
        fill_longest <= SEGMENT_REFILL * 2 + Duration::from_millis(100),
        "a request during the fill waited {fill_longest:?}"
    );
    assert_eq!(steady_longest, Duration::ZERO, "a steady request waited");
}

/// A player whose renditions arrive demuxed — video and an
/// `EXT-X-MEDIA` audio rendition from the same host — needs a request
/// per rendition per segment: two every five seconds, twenty-four a
/// minute. Every other token of a refill of a second and a half is
/// twenty, so a player sharing turns evenly with a download fell
/// behind its own playback once the burst was spent, and stalled. Each
/// rendition here notes the segments it plays, fills its buffer a
/// minute ahead and then keeps it there; beside four background
/// fetches neither may ever run dry.
#[tokio::test(start_paused = true)]
async fn a_player_with_demuxed_audio_keeps_pace_beside_background_traffic() {
    let budget = HostBudget::fresh();
    let fetchers = background_fetchers(&budget, 4);
    let start = tokio::time::Instant::now();
    let rendition = |name: &'static str, stream: Stream| {
        let budget = Arc::clone(&budget);
        tokio::spawn(async move {
            let segment = Duration::from_secs(5);
            let mut buffered = Duration::ZERO;
            while start.elapsed() < Duration::from_secs(900) {
                let ahead = buffered.saturating_sub(start.elapsed());
                if ahead > Duration::from_secs(60) {
                    tokio::time::sleep(ahead - Duration::from_secs(60)).await;
                }
                budget.note_player_segment("cdn.example:443", stream, segment);
                tokio::time::timeout(SEGMENT_REFILL * 8, budget.admit("cdn.example:443"))
                    .await
                    .expect("the request was admitted");
                // Played up to now: the buffer runs dry once playback
                // passes what has been fetched.
                assert!(
                    buffered == Duration::ZERO || buffered >= start.elapsed(),
                    "{name} ran dry {:?} into playback",
                    start.elapsed()
                );
                tokio::time::sleep(Duration::from_millis(300)).await;
                buffered += segment;
            }
        })
    };
    let (video, audio) = (
        rendition("video", Stream::Main),
        rendition("audio", Stream::Audio),
    );
    let (video, audio) = (video.await, audio.await);
    for fetcher in &fetchers {
        fetcher.abort();
    }
    video.expect("video kept pace");
    audio.expect("audio kept pace");
}

/// How many tokens the player waited for go before a waiting background
/// request gets one: alternate while the player's own segments leave
/// room, more while they need more of the refill, none once their need
/// with a quarter to spare reaches the refill.
#[test]
fn the_players_turns_follow_what_its_renditions_need() {
    let per = |segments: f64, seconds: f64| segments / seconds;
    // One muxed rendition, five-second segments: alternation is room.
    assert_eq!(player_turns(per(1.0, 5.0), SEGMENT_REFILL), Some(1));
    // Video and audio, five-second segments: three turns to one.
    assert_eq!(player_turns(per(2.0, 5.0), SEGMENT_REFILL), Some(3));
    // Video and audio at two seconds need more than the refill gives.
    assert_eq!(player_turns(per(2.0, 2.0), SEGMENT_REFILL), None);
    // Nothing known: alternate, as before.
    assert_eq!(player_turns(0.0, SEGMENT_REFILL), Some(1));
}

proptest! {
    /// Whatever the renditions need, the player's share of a waiting
    /// line covers it with room to spare, or background traffic gets no
    /// turn while the player waits.
    #[test]
    fn the_players_share_covers_its_need_with_room(demand in 0.0f64..2.0) {
        let refill_rate = 1.0 / SEGMENT_REFILL.as_secs_f64();
        if let Some(turns) = player_turns(demand, SEGMENT_REFILL) {
            let share = f64::from(turns) / f64::from(turns + 1) * refill_rate;
            prop_assert!(turns >= 1);
            prop_assert!(share >= demand * PLAYER_HEADROOM - 1e-9);
        } else {
            prop_assert!(demand * PLAYER_HEADROOM >= refill_rate - 1e-9);
        }
    }
}

/// A rendition counts toward what the player needs while its segments
/// keep coming: one the player stopped fetching — a level it switched
/// away from, a stream it left — stops counting a few segments later.
#[tokio::test(start_paused = true)]
async fn a_rendition_the_player_stopped_fetching_stops_counting() {
    let budget = HostBudget::fresh();
    budget.note_player_segment("cdn.example:443", Stream::Main, Duration::from_secs(5));
    budget.note_player_segment("cdn.example:443", Stream::Audio, Duration::from_secs(5));
    assert!((budget.player_demand("cdn.example:443") - 0.4).abs() < 1e-9);
    tokio::time::sleep(Duration::from_secs(20)).await;
    budget.note_player_segment("cdn.example:443", Stream::Audio, Duration::from_secs(5));
    tokio::time::sleep(Duration::from_secs(20)).await;
    assert!(
        (budget.player_demand("cdn.example:443") - 0.2).abs() < 1e-9,
        "the video rendition stopped counting, the audio one did not"
    );
}

/// The player plays one stream of each kind at a time: one main stream,
/// one audio rendition, one subtitle rendition. A level switch, or an
/// audio track switch, replaces the stream of its kind rather than
/// adding one — two of a kind counted at once would ask background
/// traffic to leave room for a stream nobody plays.
#[tokio::test(start_paused = true)]
async fn a_level_switch_replaces_the_stream_rather_than_adding_one() {
    let budget = HostBudget::fresh();
    budget.note_player_segment("cdn.example:443", Stream::Main, Duration::from_secs(5));
    budget.note_player_segment("cdn.example:443", Stream::Main, Duration::from_secs(4));
    assert!(
        (budget.player_demand("cdn.example:443") - 0.25).abs() < 1e-9,
        "the stream switched to replaced the one switched from"
    );
}

/// A player switching levels mid-fill, one muxed stream throughout,
/// still shares the host with background traffic as one stream does.
#[tokio::test(start_paused = true)]
async fn a_level_switch_mid_fill_keeps_background_turns() {
    use std::sync::atomic::{AtomicUsize, Ordering};
    let budget = HostBudget::fresh();
    let taken = Arc::new(AtomicUsize::new(0));
    let fetchers: Vec<_> = (0..4)
        .map(|_| {
            let (budget, taken) = (Arc::clone(&budget), Arc::clone(&taken));
            tokio::spawn(async move {
                loop {
                    budget.admit_background("cdn.example:443").await;
                    taken.fetch_add(1, Ordering::SeqCst);
                    tokio::time::sleep(Duration::from_millis(300)).await;
                }
            })
        })
        .collect();
    for request in 0..60u32 {
        // Every few segments the player moves to the other level.
        let segment = if (request / 4) % 2 == 0 { 5 } else { 6 };
        budget.note_player_segment(
            "cdn.example:443",
            Stream::Main,
            Duration::from_secs(segment),
        );
        tokio::time::timeout(SEGMENT_REFILL * 8, budget.admit("cdn.example:443"))
            .await
            .expect("the request was admitted");
        tokio::time::sleep(Duration::from_millis(300)).await;
    }
    for fetcher in &fetchers {
        fetcher.abort();
    }
    let taken = taken.load(Ordering::SeqCst);
    assert!(
        taken >= 40,
        "background took {taken} beside the player's 60"
    );
}

/// A lone segment shorter than half a second says nothing the budget
/// can trust about the player's pace — a tiny trailing segment, a
/// broken duration — and is not counted, rather than counted as a
/// stream asking several times a second.
#[tokio::test(start_paused = true)]
async fn a_segment_too_short_to_trust_is_not_counted() {
    let budget = HostBudget::fresh();
    budget.note_player_segment("cdn.example:443", Stream::Main, Duration::from_millis(100));
    assert_eq!(budget.player_demand("cdn.example:443"), 0.0);
}

/// Short segments that recur are the stream's pace, not a tail: a
/// rendition of 400 ms segments asks for more than the refill gives,
/// so a background request beside it gets no turn while the player
/// waits, and a normal segment after them is counted as itself.
#[tokio::test(start_paused = true)]
async fn recurring_short_segments_count_toward_the_players_need() {
    let budget = HostBudget::fresh();
    let host = "cdn.example:443";
    budget.note_player_segment(host, Stream::Main, Duration::from_millis(400));
    budget.note_player_segment(host, Stream::Main, Duration::from_millis(400));
    let need = budget.player_demand(host);
    assert!(need >= 2.0, "{need}");
    assert_eq!(player_turns(need, SEGMENT_REFILL), None);
    budget.note_player_segment(host, Stream::Main, Duration::from_secs(5));
    let need = budget.player_demand(host);
    assert!((need - 0.2).abs() < 1e-9, "{need}");
}

/// A player whose need with a quarter to spare reaches the refill —
/// here video and audio at two seconds, sixty requests a minute
/// against forty — keeps every token while it waits, and a background
/// request beside it waits — it is never refused — until the player
/// stops asking.
#[tokio::test(start_paused = true)]
async fn background_traffic_waits_out_a_player_that_needs_every_token() {
    let budget = HostBudget::fresh();
    let player = {
        let budget = Arc::clone(&budget);
        tokio::spawn(async move {
            let start = tokio::time::Instant::now();
            while start.elapsed() < Duration::from_secs(600) {
                budget.note_player_segment("cdn.example:443", Stream::Main, Duration::from_secs(2));
                budget.note_player_segment(
                    "cdn.example:443",
                    Stream::Audio,
                    Duration::from_secs(2),
                );
                budget.admit("cdn.example:443").await;
            }
        })
    };
    tokio::time::sleep(Duration::from_millis(10)).await;
    let asked = tokio::time::Instant::now();
    tokio::time::timeout(
        Duration::from_secs(700),
        budget.admit_background("cdn.example:443"),
    )
    .await
    .expect("admitted once the player stopped");
    assert!(
        asked.elapsed() >= Duration::from_secs(590),
        "it waited for the player: {:?}",
        asked.elapsed()
    );
    player.await.expect("player");
}

/// The player's other requests count toward what it needs, as they
/// count toward the turns it takes. A playlist that names a fresh key
/// for every five-second segment has the player asking for a key and a
/// segment every five seconds — twenty-four requests a minute — and
/// counting only the segment's twelve chose alternation, which gives
/// the player twenty a minute beside a download, and its buffer
/// drained. Every token the player waited for counts toward its turns;
/// so every request it makes counts toward its need, the segments by
/// the playback they buy and the rest as they arrive.
#[tokio::test(start_paused = true)]
async fn a_player_fetching_a_key_per_segment_keeps_pace_beside_background_traffic() {
    let budget = HostBudget::fresh();
    let fetchers = background_fetchers(&budget, 4);
    let start = tokio::time::Instant::now();
    let player = {
        let budget = Arc::clone(&budget);
        tokio::spawn(async move {
            let segment = Duration::from_secs(5);
            let mut buffered = Duration::ZERO;
            while start.elapsed() < Duration::from_secs(900) {
                let ahead = buffered.saturating_sub(start.elapsed());
                if ahead > Duration::from_secs(60) {
                    tokio::time::sleep(ahead - Duration::from_secs(60)).await;
                }
                // The segment's key, then the segment.
                budget.note_player_request("cdn.example:443");
                tokio::time::timeout(SEGMENT_REFILL * 8, budget.admit("cdn.example:443"))
                    .await
                    .expect("the key was admitted");
                budget.note_player_segment("cdn.example:443", Stream::Main, segment);
                tokio::time::timeout(SEGMENT_REFILL * 8, budget.admit("cdn.example:443"))
                    .await
                    .expect("the segment was admitted");
                assert!(
                    buffered == Duration::ZERO || buffered >= start.elapsed(),
                    "the player ran dry {:?} into playback",
                    start.elapsed()
                );
                tokio::time::sleep(Duration::from_millis(300)).await;
                buffered += segment;
            }
        })
    };
    let played = player.await;
    for fetcher in &fetchers {
        fetcher.abort();
    }
    played.expect("the player kept pace");
}

/// What the player needs counts its other requests at the rate they
/// arrive, beside its segments' pace, and forgets them once they stop.
#[test]
fn the_players_other_requests_count_toward_its_need() {
    let start = Instant::now();
    let mut demand = Demand::default();
    let mut now = start;
    for _ in 0..12 {
        demand.note(Stream::Main, Duration::from_secs(5), now);
        demand.note_other(now);
        now += Duration::from_secs(5);
    }
    let need = demand.per_second(now);
    assert!(
        (need - 0.4).abs() < 0.05,
        "a key and a segment every five seconds: {need}"
    );
    let later = now + Duration::from_secs(600);
    assert_eq!(demand.per_second(later), 0.0, "stopped: forgotten");
}

proptest! {
    /// However the player's other requests arrive, they add no more
    /// than their count over the shortest span the rate is taken over,
    /// never a negative need, and nothing once a minute has passed
    /// without one.
    #[test]
    fn the_other_requests_rate_is_bounded_and_forgets(
        gaps in proptest::collection::vec(0u64..30_000, 1..40),
    ) {
        let start = Instant::now();
        let mut demand = Demand::default();
        let mut now = start;
        for gap in &gaps {
            now += Duration::from_millis(*gap);
            demand.note_other(now);
        }
        let need = demand.per_second(now);
        #[allow(clippy::cast_precision_loss)]
        let most = gaps.len() as f64 / 10.0;
        prop_assert!(need >= 0.0 && need <= most + 1e-9, "{need} over {most}");
        prop_assert_eq!(demand.per_second(now + Duration::from_secs(61)), 0.0);
    }
}

/// The rate is read off the requests seen so far, from the second one
/// on: a key every five seconds reads as one every five seconds within
/// ten seconds of the first, not as a fraction of the minute. The
/// requests that start playback together read as a pace over the ten
/// seconds the rate is never taken under — overstating it at first,
/// on purpose, and less as the minute goes on.
#[test]
fn the_other_requests_rate_reads_the_pace_early_and_overstates_a_start() {
    let start = Instant::now();
    let mut periodic = Demand::default();
    periodic.note_other(start);
    periodic.note_other(start + Duration::from_secs(5));
    let early = periodic.per_second(start + Duration::from_secs(10));
    assert!(
        (early - 0.2).abs() < 1e-9,
        "one every five seconds: {early}"
    );

    let mut starting = Demand::default();
    for _ in 0..4 {
        starting.note_other(start);
    }
    let at_start = starting.per_second(start + Duration::from_secs(1));
    assert!(
        (at_start - 0.4).abs() < 1e-9,
        "four at once over ten seconds"
    );
    let later = starting.per_second(start + Duration::from_secs(40));
    assert!(
        (later - 0.1).abs() < 1e-9,
        "and over the forty since: {later}"
    );
}

/// Background traffic beside an unpaced download still gets a token:
/// the hold leaves fewer tokens than the reserve background traffic
/// keeps for the player, and a download's own subtitle tracks, staged
/// beside its transfer with nothing playing, waited out their deadline
/// and the download finished without them. Under the hold the reserve
/// is what the hold leaves, less the token being taken.
#[tokio::test(start_paused = true)]
async fn background_traffic_beside_an_unpaced_download_still_gets_a_token() {
    let budget = HostBudget::fresh();
    let _run = budget.unpaced_run(16);
    tokio::time::timeout(
        SEGMENT_REFILL * 2,
        budget.admit_background("cdn.example:443"),
    )
    .await
    .expect("a background request is admitted beside the download");
    let _second = budget.unpaced_run(16);
    tokio::time::timeout(
        SEGMENT_REFILL * 2,
        budget.admit_background("cdn.example:443"),
    )
    .await
    .expect("and beside two, with the hold at one");
}

proptest! {
    /// However the player's segments arrive — any stream, any duration,
    /// any gaps — the need they make is never negative and never more
    /// than every stream asking for its shortest counted segment twice a
    /// second; and a stream whose short segments recur asks at least that.
    #[test]
    fn the_segments_need_is_bounded_and_a_short_run_asks_its_pace(
        notes in proptest::collection::vec((0usize..3, 0u64..120_000, 0u64..10_000), 1..40),
        run in 2usize..6,
    ) {
        let streams = [Stream::Main, Stream::Audio, Stream::Subtitles];
        let mut demand = Demand::default();
        let mut now = Instant::now();
        for (which, millis, gap) in notes {
            now += Duration::from_millis(gap);
            demand.note(streams[which], Duration::from_millis(millis), now);
        }
        let need = demand.per_second(now);
        prop_assert!(need >= 0.0);
        prop_assert!(need <= 3.0 * 2.0 + 1e-9, "{need}");
        let mut short = Demand::default();
        for _ in 0..run {
            short.note(Stream::Main, Duration::from_millis(400), now);
        }
        prop_assert!(short.per_second(now) >= 2.0 - 1e-9);
    }

    /// A stream's slot reads back as the stream, and nothing else reads
    /// as one.
    #[test]
    fn a_streams_slot_reads_back_as_it_and_nothing_else_does(other in "[a-z]{0,8}") {
        for stream in [Stream::Main, Stream::Audio, Stream::Subtitles] {
            prop_assert_eq!(Stream::from_slot(stream.slot()), Some(stream));
        }
        if !["main", "audio", "subs"].contains(&other.as_str()) {
            prop_assert_eq!(Stream::from_slot(&other), None);
        }
    }

    /// The reserve background traffic keeps beside free downloads is
    /// never more than asked, never more than one under what the hold
    /// leaves, and is what was asked with none running.
    #[test]
    fn the_reserve_under_a_hold_never_exceeds_the_hold(
        reserve in 0u32..20,
        in_flight in 0u32..64,
    ) {
        let budget = HostBudget::new(SEGMENT_BURST, SEGMENT_REFILL);
        prop_assert_eq!(budget.reserve_under_hold(reserve), reserve);
        let _run = budget.unpaced_run(in_flight);
        let kept = budget.reserve_under_hold(reserve);
        prop_assert!(kept <= reserve);
        if in_flight > 0 {
            prop_assert!(kept < budget.held_to(in_flight));
        }
    }
}

/// A normal segment ends a run of short ones: the next short segment
/// after it is a lone one again, and is not counted.
#[test]
fn a_normal_segment_ends_a_short_run() {
    let now = Instant::now();
    let mut demand = Demand::default();
    demand.note(Stream::Main, Duration::from_millis(400), now);
    demand.note(Stream::Main, Duration::from_millis(400), now);
    demand.note(Stream::Main, Duration::from_secs(5), now);
    demand.note(Stream::Main, Duration::from_millis(400), now);
    let need = demand.per_second(now);
    assert!(
        (need - 0.2).abs() < 1e-9,
        "the lone short one is not counted: {need}"
    );
}

/// A cached row's probe waiting beside a player filling its buffer and a
/// download taking turns with it holds up neither: the download takes
/// the turn the player owes it though a probe waits, so the player's
/// line moves on, and the player is never kept waiting past a few
/// refills.
#[tokio::test(start_paused = true)]
async fn a_waiting_probe_does_not_stall_a_player_taking_turns_with_a_download() {
    let budget = HostBudget::fresh();
    let host = "cdn.example:443";
    for _ in 0..SEGMENT_BURST {
        budget.admit(host).await;
    }
    let download = {
        let budget = Arc::clone(&budget);
        tokio::spawn(async move {
            loop {
                budget.admit_background(host).await;
            }
        })
    };
    let probe = {
        let budget = Arc::clone(&budget);
        tokio::spawn(async move { budget.admit_probe(host).await })
    };
    tokio::time::sleep(Duration::from_millis(10)).await;
    for _ in 0..12 {
        tokio::time::timeout(SEGMENT_REFILL * 4, budget.admit(host))
            .await
            .expect("the player is not held up behind the probe and the download");
    }
    download.abort();
    probe.abort();
}

/// A cached row's probe never takes a token while a player request
/// waits in the host's line, even with tokens on hand: those are the
/// player's next requests. It goes once the line is empty. The line is
/// held here as a waiting player holds it. A real player waits there
/// only while there is no token it may take, and then comes due on the
/// same tick a probe ignoring the line would, which would leave the
/// order to the scheduler.
#[tokio::test(start_paused = true)]
async fn a_probe_never_takes_a_token_while_a_player_waits_in_the_line() {
    let budget = HostBudget::fresh();
    let host = "cdn.example:443";
    let line = budget.line(host);
    let player_waiting = line.lock().await;
    let probe = {
        let budget = Arc::clone(&budget);
        tokio::spawn(async move { budget.admit_probe(host).await })
    };
    tokio::time::sleep(SEGMENT_REFILL * 3).await;
    assert!(
        !probe.is_finished(),
        "the probe took a token while the player waited in the line"
    );
    // Never fetched from, the host has no bucket yet; one taken from
    // would show the token gone.
    let on_hand = budget.on_hand(host);
    assert!(
        on_hand.is_none() || on_hand == Some(f64::from(SEGMENT_BURST)),
        "the tokens are still the player's: {on_hand:?}"
    );
    drop(player_waiting);
    tokio::time::timeout(SEGMENT_REFILL * 2, probe)
        .await
        .expect("the probe goes once the line is empty")
        .expect("the probe ends");
}

/// Background traffic never takes a token while a cached row's probe
/// waits at the host, even with tokens above its reserve on hand: the
/// probe goes first. A probe that found a player in the line waits out
/// a refill whatever the bucket holds, and is still asleep when the
/// player has gone; background traffic looking then finds the line
/// empty and tokens above its reserve, and leaves them to the probe.
#[tokio::test(start_paused = true)]
async fn background_traffic_never_takes_a_token_while_a_probe_waits() {
    let budget = HostBudget::fresh();
    let host = "cdn.example:443";
    let line = budget.line(host);
    let player_waiting = line.lock().await;
    // Both find the player in the line and sleep a refill: the
    // background request first, so it is first to look again.
    let background = {
        let budget = Arc::clone(&budget);
        tokio::spawn(async move { budget.admit_background(host).await })
    };
    tokio::time::sleep(Duration::from_millis(1)).await;
    let probe = {
        let budget = Arc::clone(&budget);
        tokio::spawn(async move { budget.admit_probe(host).await })
    };
    tokio::time::sleep(Duration::from_millis(1)).await;
    assert!(
        budget.probe_waiting(host),
        "the probe waits behind the player"
    );
    drop(player_waiting);
    // Past the probe's next look, before the background request's.
    tokio::time::sleep(SEGMENT_REFILL).await;
    assert!(
        !background.is_finished(),
        "background traffic took a token while a probe waited"
    );
    assert!(probe.is_finished(), "the probe went first");
    tokio::time::timeout(SEGMENT_REFILL * 2, background)
        .await
        .expect("background traffic goes once no probe waits")
        .expect("the request ends");
}
