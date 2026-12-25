//! The grouping read's class ([`Class::Spare`]) takes the gate's spare
//! turns: it stands back while any other request waits, it leaves a
//! waiting retry its room, the gate lets it wait a whole window for its
//! turn rather than turn it away (a caller's own budget still ends its
//! wait), and it never counts as waiting itself, so nothing stands back
//! for it.
//!
//! A cold Home with the video sources on used to spend AniList's
//! background share on the grouping read in its first seconds, and the
//! stills, banners and airing seeds asked after it were refused unsent.

use std::time::Duration;

use wiremock::matchers::method;
use wiremock::{Mock, MockServer, ResponseTemplate};

use super::{as_spare, in_background, share_for_tests, Ask, Class, Pace, Purpose, ANILIST};
use crate::meta::anilist::post_graphql_public;

const STILLS: Ask = Ask::shows(Purpose::Stills, 1);
const GROUPING: Ask = Ask::shows(Purpose::TrackerMap, 1);

async fn anilist() -> MockServer {
    let server = MockServer::start().await;
    Mock::given(method("POST"))
        .respond_with(
            ResponseTemplate::new(200).set_body_string(r#"{"data":{"Page":{"media":[]}}}"#),
        )
        .mount(&server)
        .await;
    server
}

async fn ask(uri: &str, what: Ask) -> crate::error::Result<bytes::Bytes> {
    post_graphql_public(&reqwest::Client::new(), uri, &serde_json::json!({}), what).await
}

#[tokio::test]
async fn a_spare_request_waits_for_its_turn_past_the_background_wait() {
    // The next turn comes 600 ms after the first request, past the
    // background wait of 200 ms: a background fill is turned away, a
    // spare request waits for the turn, inside its wait of a whole
    // window, and goes.
    let server = anilist().await;
    let uri = server.uri();
    let _gate = share_for_tests(
        &uri,
        Pace {
            window: Duration::from_secs(1),
            min_gap: Duration::from_millis(600),
            background_wait: Duration::from_millis(200),
            ..ANILIST
        },
    );
    in_background(ask(&uri, STILLS)).await.expect("first");
    let fill = in_background(ask(&uri, STILLS)).await;
    assert!(
        fill.is_err(),
        "a background fill waits no longer than its wait"
    );
    let spare = in_background(as_spare(ask(&uri, GROUPING))).await;
    assert!(
        spare.is_ok(),
        "the spare request was turned away: {spare:?}"
    );
}

#[tokio::test]
async fn a_spare_request_stands_back_while_another_request_waits() {
    // A lane of background lookups holds its place in the queue: the
    // spare request whose turn has come still waits until the place is
    // given up.
    let server = anilist().await;
    let uri = server.uri();
    let gate = share_for_tests(
        &uri,
        Pace {
            min_gap: Duration::from_millis(100),
            background_wait: Duration::from_secs(5),
            ..ANILIST
        },
    );
    in_background(ask(&uri, STILLS)).await.expect("first");
    let waiting_lane = super::place(&uri);
    let mut spare = std::pin::pin!(in_background(as_spare(ask(&uri, GROUPING))));
    tokio::select! {
        _ = &mut spare => panic!("sent while another request waited"),
        () = tokio::time::sleep(Duration::from_millis(500)) => {}
    }
    drop(waiting_lane);
    spare.await.expect("spare");
    assert_eq!(gate.let_go(), vec![Class::Background, Class::Spare]);
}

#[tokio::test]
async fn a_spare_request_goes_beside_a_waiting_retry_while_the_window_has_room_for_both() {
    // A held-back still or banner waits for a retry's turn, which comes
    // only while the window holds fewer than half the background share.
    // With room in the window for the retry after it, a spare request
    // whose turn has come goes: it takes nothing the retry waits for.
    let server = anilist().await;
    let uri = server.uri();
    let gate = share_for_tests(
        &uri,
        Pace {
            min_gap: Duration::from_millis(100),
            background_wait: Duration::from_secs(5),
            ..ANILIST
        },
    );
    in_background(ask(&uri, STILLS)).await.expect("first");
    let _retry_waiting = super::retry_place(&uri);
    let spare = tokio::time::timeout(
        Duration::from_millis(1_500),
        in_background(as_spare(ask(&uri, GROUPING))),
    )
    .await
    .expect("the spare request stood back for a retry the window had room for");
    spare.expect("spare");
    assert_eq!(gate.let_go(), vec![Class::Background, Class::Spare]);
}

#[tokio::test]
async fn a_spare_request_never_takes_the_last_turn_a_waiting_retry_has() {
    // A window of six, two held for the user: the background share is
    // four, a retry may go while the window holds fewer than two, and a
    // spare request alone while it holds fewer than two. With one
    // request in the window and a retry waiting, the next turn is the
    // retry's last, and the spare request leaves it alone until the
    // retry has gone.
    let server = anilist().await;
    let uri = server.uri();
    let gate = share_for_tests(
        &uri,
        Pace {
            window: Duration::from_secs(5),
            capacity: 6,
            reserve: 2,
            min_gap: Duration::from_millis(100),
            background_wait: Duration::from_secs(5),
            ..ANILIST
        },
    );
    in_background(ask(&uri, STILLS)).await.expect("first");
    let retry_waiting = super::retry_place(&uri);
    let mut spare = std::pin::pin!(in_background(as_spare(ask(&uri, GROUPING))));
    tokio::select! {
        _ = &mut spare => panic!("took the turn a waiting retry had"),
        () = tokio::time::sleep(Duration::from_millis(1_000)) => {}
    }
    drop(retry_waiting);
    spare.await.expect("spare");
    assert_eq!(gate.let_go(), vec![Class::Background, Class::Spare]);
}

#[tokio::test]
async fn a_spare_request_held_for_a_retry_goes_once_the_retry_is_done() {
    // The same window, the retry's last turn held for it. The retry is
    // done a moment later, and the spare request, whose own share has
    // room, goes then rather than at the turn it worked out while the
    // retry waited, when the first request leaves the window.
    let server = anilist().await;
    let uri = server.uri();
    let gate = share_for_tests(
        &uri,
        Pace {
            window: Duration::from_secs(5),
            capacity: 6,
            reserve: 2,
            min_gap: Duration::from_millis(100),
            background_wait: Duration::from_secs(5),
            ..ANILIST
        },
    );
    in_background(ask(&uri, STILLS)).await.expect("first");
    let retry_waiting = super::retry_place(&uri);
    let release = async move {
        tokio::time::sleep(Duration::from_millis(300)).await;
        drop(retry_waiting);
    };
    let spare = async {
        tokio::time::timeout(
            Duration::from_millis(1_500),
            in_background(as_spare(ask(&uri, GROUPING))),
        )
        .await
    };
    let (spare, ()) = tokio::join!(spare, release);
    spare
        .expect("the spare request waited for the window after the retry was done")
        .expect("spare");
    assert_eq!(gate.let_go(), vec![Class::Background, Class::Spare]);
}

#[test]
fn a_spare_request_that_stood_back_is_not_logged_as_behind_a_retry() {
    // A sent line's `behind_retry` says a retry sent before it made it
    // wait. A spare request that stood back for another waiting request
    // waited behind no retry, and its line says so.
    let lines = super::sent_tests::sent_lines_of(|| async {
        let server = anilist().await;
        let uri = server.uri();
        let _gate = share_for_tests(
            &uri,
            Pace {
                min_gap: Duration::from_millis(100),
                ..ANILIST
            },
        );
        in_background(ask(&uri, STILLS)).await.expect("first");
        let waiting = super::place(&uri);
        // Held past the spare request's own turn, so it stands back.
        let release = async move {
            tokio::time::sleep(Duration::from_millis(1_000)).await;
            drop(waiting);
        };
        let (spare, ()) = tokio::join!(in_background(as_spare(ask(&uri, GROUPING))), release);
        spare.expect("spare");
    });
    let spare = lines
        .iter()
        .find(|line| line.contains("class=Spare"))
        .expect("the spare request's line");
    assert!(spare.contains("behind_retry=false"), "{spare}");
}

#[tokio::test]
async fn a_waiting_spare_request_makes_nothing_stand_back() {
    // Neither a retry nor another spare request stands back for it.
    let server = anilist().await;
    let uri = server.uri();
    let gate = share_for_tests(
        &uri,
        Pace {
            min_gap: Duration::from_secs(30),
            background_wait: Duration::from_secs(60),
            ..ANILIST
        },
    );
    in_background(ask(&uri, STILLS)).await.expect("first");
    let mut waiting = std::pin::pin!(in_background(as_spare(ask(&uri, GROUPING))));
    tokio::select! {
        _ = &mut waiting => panic!("sent inside the gap"),
        () = tokio::time::sleep(Duration::from_millis(200)) => {}
    }
    assert_eq!(gate.waiting(), 0, "counted while it waits");
}

#[tokio::test]
async fn a_lane_holding_spare_lookups_makes_nothing_stand_back() {
    let server = anilist().await;
    let uri = server.uri();
    let gate = share_for_tests(
        &uri,
        Pace {
            min_gap: Duration::from_secs(30),
            background_wait: Duration::from_secs(60),
            ..ANILIST
        },
    );
    in_background(ask(&uri, STILLS)).await.expect("first");
    let client = reqwest::Client::new();
    let mut held = std::pin::pin!(in_background(as_spare(
        crate::meta::anilist_recording::recording_coalesced(&client, "spare-lane", 1, Some(&uri)),
    )));
    tokio::select! {
        _ = &mut held => panic!("sent inside the gap"),
        () = tokio::time::sleep(Duration::from_millis(200)) => {}
    }
    assert_eq!(gate.let_go().len(), 1, "the lane's lookup left");
    assert_eq!(gate.waiting(), 0, "counted while it holds lookups");
}

/// A pace small enough for a property run to fill its windows.
fn small_pace(capacity: usize, reserve: usize, gap_ms: u64) -> Pace {
    Pace {
        window: Duration::from_millis(5_000),
        capacity,
        reserve,
        min_gap: Duration::from_millis(gap_ms),
        ..ANILIST
    }
}

proptest::proptest! {
    /// A spare request waits a whole window for its turn, never leaves
    /// sooner than a background fill would, and never leaves once the
    /// window holds the background share less the reserve: what is left
    /// of the share stays the background fills'.
    #[test]
    fn a_spare_request_goes_behind_the_fills_and_leaves_them_the_reserve(
        capacity in 1usize..30,
        reserve in 0usize..10,
        gap_ms in 0u64..300,
        now_ms in 0u64..10_000,
        mut sends in proptest::collection::vec(0u64..10_000, 0..40),
    ) {
        sends.sort_unstable();
        let pace = small_pace(capacity, reserve, gap_ms);
        let base = tokio::time::Instant::now();
        let mut ledger = super::Ledger::default();
        for &ms in &sends {
            ledger.record_send(&pace, base + Duration::from_millis(ms));
        }
        let now = base + Duration::from_millis(now_ms.max(sends.last().copied().unwrap_or(0)));
        let spare = ledger.ready_at(&pace, Class::Spare, now);
        proptest::prop_assert_eq!(pace.wait_for(Class::Spare), pace.window);
        proptest::prop_assert!(spare >= ledger.ready_at(&pace, Class::Background, now));
        let share_left = pace
            .capacity_for(Class::Background)
            .saturating_sub(pace.reserve)
            .max(1);
        proptest::prop_assert!(ledger.in_window(&pace, spare) < share_left);
    }

    /// While any request of another class waits, a spare request's turn
    /// is at least a gap away, as a retry's is; with none waiting it is
    /// the ledger's.
    #[test]
    fn a_spare_request_stands_back_while_another_waits(
        gap_ms in 0u64..300,
        waiting in 0usize..3,
        mut sends in proptest::collection::vec(0u64..10_000, 0..10),
    ) {
        sends.sort_unstable();
        let pace = small_pace(25, 5, gap_ms);
        let base = tokio::time::Instant::now();
        let mut ledger = super::Ledger::default();
        for &ms in &sends {
            ledger.record_send(&pace, base + Duration::from_millis(ms));
        }
        let now = base + Duration::from_millis(sends.last().copied().unwrap_or(0));
        let fresh = std::sync::atomic::AtomicUsize::new(waiting);
        let at = super::turn::ready_at(&pace, &ledger, &fresh, Class::Spare, now);
        let own = ledger.ready_at(&pace, Class::Spare, now);
        if waiting == 0 {
            proptest::prop_assert_eq!(at, own);
        } else {
            proptest::prop_assert!(at >= own);
            proptest::prop_assert!(at > now);
        }
    }

    /// While a held-back fill waits for its retry, a spare request
    /// leaves only once the window, with it, still leaves the retry its
    /// turn; no other class, and no spare request with no retry
    /// waiting, is held.
    #[test]
    fn a_spare_request_leaves_a_waiting_retry_its_turn(
        capacity in 4usize..30,
        gap_ms in 0u64..300,
        retries in 0usize..3,
        class in proptest::sample::select(vec![
            Class::Interactive,
            Class::Background,
            Class::Retry,
            Class::Spare,
        ]),
        mut sends in proptest::collection::vec(0u64..10_000, 0..30),
    ) {
        sends.sort_unstable();
        let pace = small_pace(capacity, 2, gap_ms);
        let base = tokio::time::Instant::now();
        let mut ledger = super::Ledger::default();
        for &ms in &sends {
            ledger.record_send(&pace, base + Duration::from_millis(ms));
        }
        let now = base + Duration::from_millis(sends.last().copied().unwrap_or(0));
        let fresh = std::sync::atomic::AtomicUsize::new(0);
        let waiting = std::sync::atomic::AtomicUsize::new(retries);
        let at = super::turn::ready_at(&pace, &ledger, &fresh, class, now);
        let held = super::turn::beside_retries(&pace, &ledger, &waiting, class, at, now);
        proptest::prop_assert!(held >= at);
        // Held back, it looks again a moment later, as one standing back
        // does (50 ms at least), so a retry done meanwhile frees it.
        let moment = now + pace.min_gap.max(Duration::from_millis(50));
        if class != Class::Spare || retries == 0 {
            proptest::prop_assert_eq!(held, at);
        } else if pace.retry_capacity() > 1 {
            if ledger.in_window(&pace, at) + 1 < pace.retry_capacity() {
                proptest::prop_assert_eq!(held, at);
            } else {
                proptest::prop_assert!(held > now);
                proptest::prop_assert!(held <= at.max(moment));
            }
        } else {
            proptest::prop_assert!(held > now);
            proptest::prop_assert!(held <= at.max(moment));
        }
    }

    /// A spare request takes a turn in a quiet gate only: never sooner
    /// than four gaps after the last request counted — from its answer,
    /// once it has one — so a request asked just after it waits no
    /// longer than it would behind any other, and a launch's burst of
    /// stills and banners never has a spare request among it. The quiet
    /// moment is never longer than half a window, so with room in the
    /// window its turn comes inside its wait.
    #[test]
    fn a_spare_request_leaves_a_quiet_moment_after_the_last_request(
        gap_ms in 0u64..2_000,
        now_ms in 0u64..10_000,
        answered_ms in proptest::option::of(0u64..3_000),
        mut sends in proptest::collection::vec(0u64..10_000, 1..10),
    ) {
        sends.sort_unstable();
        let pace = small_pace(25, 5, gap_ms);
        let base = tokio::time::Instant::now();
        let mut ledger = super::Ledger::default();
        for &ms in &sends {
            ledger.record_send(&pace, base + Duration::from_millis(ms));
        }
        let mut last = base + Duration::from_millis(*sends.last().expect("one send"));
        if let Some(answered_ms) = answered_ms {
            let answered = last + Duration::from_millis(answered_ms);
            ledger.settle(last, answered);
            last = answered;
        }
        let now = base + Duration::from_millis(now_ms);
        let fresh = std::sync::atomic::AtomicUsize::new(0);
        let at = super::turn::ready_at(&pace, &ledger, &fresh, Class::Spare, now);
        let quiet = (pace.min_gap * 4).min(pace.window / 2);
        proptest::prop_assert!(at >= last + quiet);
        proptest::prop_assert!(at >= now);
        let background = super::turn::ready_at(&pace, &ledger, &fresh, Class::Background, now);
        proptest::prop_assert!(at >= background);
        // Fewer than ten sends leave the window room, and the least gap
        // is under half a window: nothing but the quiet moment holds it.
        proptest::prop_assert!(at <= now.max(last + pace.window / 2));
    }
}

#[tokio::test]
async fn the_scopes_keep_a_viewers_request_and_a_retry_as_they_are() {
    // What each scope makes of a request already counted as each class,
    // every class: a spare scope lifts only a background fill, so a
    // read the viewer waits on, or a retry, keeps its own turn; a fill's
    // background scope lifts the viewer's request alone, so a spare read
    // or a retry inside a fill stays what it is.
    use super::{current_class, in_class};
    let classes = [
        Class::Interactive,
        Class::Background,
        Class::Retry,
        Class::Spare,
    ];
    for class in classes {
        let spare = in_class(class, as_spare(async { current_class() })).await;
        let background = in_class(class, in_background(async { current_class() })).await;
        let (want_spare, want_background) = match class {
            Class::Interactive => (Class::Interactive, Class::Background),
            Class::Background => (Class::Spare, Class::Background),
            Class::Retry => (Class::Retry, Class::Retry),
            Class::Spare => (Class::Spare, Class::Spare),
        };
        assert_eq!(spare, want_spare, "as_spare inside {class:?}");
        assert_eq!(
            background, want_background,
            "in_background inside {class:?}"
        );
    }
}
