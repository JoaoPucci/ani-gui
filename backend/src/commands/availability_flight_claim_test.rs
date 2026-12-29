//! A walk's one claim on what it came to, as two callers sharing the
//! walk reach it at once: the first records, held inside its record
//! for as long as the test needs, while the second comes to record.
//! Every step waits on a channel, on a thread's end or on the claim's
//! own count, never on time.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc;
use std::sync::Arc;
use std::thread;

use super::Claim;

/// The first caller, recording on a thread of its own: told it is
/// inside its record on `inside`, it waits on `go`, then marks
/// `recorded`.
fn first_recording(
    claim: &Claim,
    recorded: &Arc<AtomicBool>,
) -> (
    mpsc::Receiver<()>,
    mpsc::Sender<()>,
    thread::JoinHandle<bool>,
) {
    let (inside_tx, inside) = mpsc::channel();
    let (go, go_rx) = mpsc::channel::<()>();
    let (claim, recorded) = (claim.clone(), Arc::clone(recorded));
    let first = thread::spawn(move || {
        claim.record_once(|| {
            inside_tx.send(()).expect("the test waits");
            go_rx.recv().expect("the test lets it go");
            recorded.store(true, Ordering::Release);
        })
    });
    (inside, go, first)
}

/// Spin, yielding, until `done`.
fn until(done: impl Fn() -> bool) {
    while !done() {
        thread::yield_now();
    }
}

#[test]
fn a_caller_that_comes_while_the_first_records_records_nothing() {
    let claim = Claim::default();
    let recorded = Arc::new(AtomicBool::new(false));
    let (inside, go, first) = first_recording(&claim, &recorded);
    inside.recv().expect("the first caller records");

    let second = {
        let claim = claim.clone();
        thread::spawn(move || claim.record_once(|| panic!("recorded twice")))
    };
    // It has returned, or it waits for the first caller's record.
    until(|| second.is_finished() || claim.waiting() == 1);
    go.send(()).expect("the first caller waits");

    assert!(first.join().expect("the first returns"));
    assert!(!second.join().expect("the second returns"));
    assert!(recorded.load(Ordering::Acquire));
    assert_eq!(claim.waiting(), 0);
}

/// A caller that finds the claim taken goes on to read what the record
/// wrote: a page's reading of a source, sharing its walk with another
/// check of the show, reads the source's health as soon as its survey
/// returns, to learn whether the failure put the source down. Had it
/// returned while the other caller's record was still being made, it
/// would read the source as up, and the page would not be told to ask
/// again.
#[test]
fn a_caller_that_comes_while_the_first_records_returns_once_the_record_is_made() {
    let claim = Claim::default();
    let recorded = Arc::new(AtomicBool::new(false));
    let (inside, go, first) = first_recording(&claim, &recorded);
    inside.recv().expect("the first caller records");

    let second = {
        let (claim, recorded) = (claim.clone(), Arc::clone(&recorded));
        thread::spawn(move || {
            claim.record_once(|| panic!("recorded twice"));
            // What the second caller reads on its return.
            recorded.load(Ordering::Acquire)
        })
    };
    // It has returned, or it waits for the first caller's record: the
    // first caller is still inside it either way.
    until(|| second.is_finished() || claim.waiting() == 1);
    go.send(()).expect("the first caller waits");

    assert!(first.join().expect("the first returns"));
    assert!(
        second.join().expect("the second returns"),
        "the second caller returned before the first's record was made"
    );
}
