//! Test-only: what a test sees of the rows this thread stores, or
//! drops by key, as each one is stored or dropped. Ordering is the thing it is for — what else had or
//! had not been written by the time a row landed — which a read after
//! the work returns cannot tell.

use std::cell::RefCell;

/// What a test runs as each row lands.
type Observer = Box<dyn Fn(&str)>;

thread_local! {
    static OBSERVER: RefCell<Option<Observer>> = const { RefCell::new(None) };
}

/// Run `f` with the key of each row this thread stores, until the
/// returned guard drops. A `#[tokio::test]` runs its futures on its
/// own thread, so the rows its work stores are the ones it sees.
#[must_use]
pub fn observe_puts(f: impl Fn(&str) + 'static) -> Observing {
    OBSERVER.with(|o| *o.borrow_mut() = Some(Box::new(f)));
    Observing
}

/// Stops the observation when dropped.
pub struct Observing;

impl Drop for Observing {
    fn drop(&mut self) {
        OBSERVER.with(|o| *o.borrow_mut() = None);
    }
}

/// A row is about to be stored under `key`.
pub(super) fn saw(key: &str) {
    OBSERVER.with(|o| {
        if let Some(f) = o.borrow().as_ref() {
            f(key);
        }
    });
}

thread_local! {
    static DROP_OBSERVER: RefCell<Option<Observer>> = const { RefCell::new(None) };
}

/// Run `f` with the key of each row this thread drops by its key,
/// until the returned guard drops, as [`observe_puts`] does for the
/// rows stored.
#[must_use]
pub fn observe_drops(f: impl Fn(&str) + 'static) -> ObservingDrops {
    DROP_OBSERVER.with(|o| *o.borrow_mut() = Some(Box::new(f)));
    ObservingDrops
}

/// Stops the observation of drops when dropped.
pub struct ObservingDrops;

impl Drop for ObservingDrops {
    fn drop(&mut self) {
        DROP_OBSERVER.with(|o| *o.borrow_mut() = None);
    }
}

/// A row is about to be dropped by `key`.
pub(super) fn saw_drop(key: &str) {
    DROP_OBSERVER.with(|o| {
        if let Some(f) = o.borrow().as_ref() {
            f(key);
        }
    });
}
