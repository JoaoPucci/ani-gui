//! A page answered ahead of work still running is handed a ticket for
//! it, as it is for a fill the gate held back, and learns from the
//! same wait when the work has landed.

use std::time::Duration;

use super::super::{collect, wait_any};
use super::{hold, joined};
use crate::offer::testing::{state_switched, NOWHERE};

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
