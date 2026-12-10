//! A page answered ahead of work still running is handed a ticket for
//! it, as it is for a fill the gate held back, and learns from the
//! same wait when the work has landed.

use std::time::{Duration, Instant};

use super::super::registry::{Registry, MAX_PENDING, ON_SCREEN_GRACE};
use super::super::{collect, wait_any};
use super::{hold, join, joined};
use crate::offer::testing::{state_switched, NOWHERE};

fn now() -> Instant {
    Instant::now()
}

const AT_ONCE: Duration = Duration::from_millis(40);
const WAIT: Duration = Duration::from_secs(20);

#[tokio::test]
async fn work_a_read_was_answered_ahead_of_is_noted_on_the_read_under_one_ticket() {
    let state = state_switched(NOWHERE, true);
    let (held, tickets) = collect(async { hold(&state, "survey:1:sub") }).await;
    let held = held.expect("room for the work");
    assert_eq!(tickets, [held.ticket]);
    let running = held.started.expect("the first to hold it runs it");

    // A second read joins the work and its ticket, and runs nothing.
    let (joined, again) = collect(async { hold(&state, "survey:1:sub") }).await;
    let joined = joined.expect("the work is held");
    assert_eq!(again, [held.ticket]);
    assert!(joined.started.is_none());

    // Other work is its own.
    let other = hold(&state, "survey:1:dub").expect("room");
    assert_ne!(other.ticket, held.ticket);
    drop(other);

    assert_eq!(wait_any(&[held.ticket], AT_ONCE).await, []);
    running.landed();
    assert_eq!(wait_any(&[held.ticket], WAIT).await, [(held.ticket, true)]);
}

#[tokio::test]
async fn work_dropped_unfinished_ends_its_ticket_unlanded_and_frees_its_name() {
    let state = state_switched(NOWHERE, true);
    let held = hold(&state, "survey:2:sub").expect("room");
    let waiter = tokio::spawn(async move { wait_any(&[held.ticket], WAIT).await });
    tokio::task::yield_now().await;
    drop(held.started);
    assert_eq!(waiter.await.expect("joins"), [(held.ticket, false)]);

    let next = hold(&state, "survey:2:sub").expect("room");
    assert_ne!(next.ticket, held.ticket);
    assert!(
        next.started.is_some(),
        "work held after the end is new work"
    );
}

#[tokio::test]
async fn work_is_told_apart_by_the_app_it_runs_in() {
    let (one, two) = (state_switched(NOWHERE, true), state_switched(NOWHERE, true));
    let first = hold(&one, "survey:3:sub").expect("room");
    let second = hold(&two, "survey:3:sub").expect("room");
    assert_ne!(first.ticket, second.ticket);
    assert!(second.started.is_some());
}

#[tokio::test]
async fn running_work_is_joined_by_its_ticket_and_nothing_else_is_started() {
    let state = state_switched(NOWHERE, true);
    // Nothing runs under the name: nothing to join, and nothing starts.
    let (none, noted) = collect(async { joined(&state, "survey:4:sub") }).await;
    assert_eq!(none, None);
    assert!(noted.is_empty());
    let held = hold(&state, "survey:4:sub").expect("room");
    assert!(held.started.is_some(), "joining started nothing");

    // While it runs, a read joins its ticket and is noted with it.
    let (ticket, noted) = collect(async { joined(&state, "survey:4:sub") }).await;
    assert_eq!(ticket, Some(held.ticket));
    assert_eq!(noted, [held.ticket]);
    assert_eq!(joined(&state, "survey:4:dub"), None);

    // Once it ended, there is nothing to join.
    drop(held.started);
    assert_eq!(wait_any(&[held.ticket], WAIT).await, [(held.ticket, false)]);
    assert_eq!(joined(&state, "survey:4:sub"), None);
}

#[test]
fn joining_a_waiting_key_serves_its_ticket_again_and_issues_none() {
    let mut r = Registry::default();
    let t0 = now();
    assert_eq!(
        join(&mut r, "work:1", t0),
        None,
        "nothing waits: nothing to join"
    );
    assert_eq!(r.pending("work:1"), None, "joining held nothing");
    let (t, _) = r.hold("work:1", t0).expect("room");
    r.release(t);
    let later = t0 + ON_SCREEN_GRACE * 2;
    assert!(!r.on_screen(t, later));
    assert_eq!(join(&mut r, "work:1", later), Some(t));
    assert!(r.on_screen(t, later), "served to the read that joined it");
    assert!(!r.on_screen(t, later + ON_SCREEN_GRACE), "no page waited");
    r.end("work:1", t, true);
    assert_eq!(
        join(&mut r, "work:1", later),
        None,
        "an ended key is not joined"
    );
}

#[test]
fn joining_never_takes_room_a_full_registry_lacks() {
    let mut r = Registry::default();
    for i in 0..MAX_PENDING {
        r.hold(&format!("k:{i}"), now()).expect("room");
    }
    assert_eq!(join(&mut r, "k:new", now()), None);
    assert_eq!(join(&mut r, "k:0", now()), r.pending("k:0"));
    assert_eq!(r.hold("k:new", now()), None, "still full");
}

proptest::proptest! {
    /// Joining answers what waits under the key and changes no key's
    /// ticket: whatever is joined, every key waits on what it waited on,
    /// and the next ticket issued is the one that would have been.
    #[test]
    fn joining_changes_no_ticket(
        held in proptest::collection::vec(0u8..6, 0..12),
        joins in proptest::collection::vec(0u8..8, 0..12),
    ) {
        let t0 = now();
        let (mut joined_r, mut plain) = (Registry::default(), Registry::default());
        for k in &held {
            joined_r.hold(&format!("k:{k}"), t0);
            plain.hold(&format!("k:{k}"), t0);
        }
        for k in &joins {
            let key = format!("k:{k}");
            proptest::prop_assert_eq!(join(&mut joined_r, &key, t0), plain.pending(&key));
        }
        for k in 0u8..8 {
            let key = format!("k:{k}");
            proptest::prop_assert_eq!(joined_r.pending(&key), plain.pending(&key));
        }
        proptest::prop_assert_eq!(joined_r.hold("k:fresh", t0), plain.hold("k:fresh", t0));
    }
}
