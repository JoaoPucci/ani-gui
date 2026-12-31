//! Identical lookups made at the same time share one.
//!
//! Two views asking for the same thing at once — the episode page and a
//! Continue Watching card filling the same show's thumbnails, a detail
//! read and the tracker episode map reading the same show — each sent
//! its own request, and each spent a request of AniList's allowance. A
//! lookup run through [`Inflight::run`] under a key another caller is
//! already running waits for that caller's answer and takes a copy of
//! it. Nothing is remembered once the answer is out: the next caller
//! with the key runs it again, and whatever caches the answer is the
//! lookup's own business.

use std::collections::HashMap;
use std::future::Future;
use std::sync::Mutex;

use tokio::sync::broadcast;

/// The lookups running now, by key.
pub(crate) struct Inflight<V> {
    running: Mutex<HashMap<String, broadcast::Sender<V>>>,
}

impl<V: Clone> Default for Inflight<V> {
    fn default() -> Self {
        Self {
            running: Mutex::new(HashMap::new()),
        }
    }
}

/// Takes the key off the running map when the caller running it is done
/// with it — answered, or dropped before it answered, so a caller left
/// waiting runs the lookup itself.
struct Running<'a, V> {
    running: &'a Mutex<HashMap<String, broadcast::Sender<V>>>,
    key: &'a str,
    /// The run's own channel: what its entry under `key` holds.
    sender: broadcast::Sender<V>,
}

impl<V> Running<'_, V> {
    /// Remove the run's own entry, if it is still the one under the key:
    /// once taken, the key may already hold a newer run's.
    fn take(&self) -> Option<broadcast::Sender<V>> {
        let mut running = self.running.lock().expect("inflight map poisoned");
        let ours = running
            .get(self.key)
            .is_some_and(|sender| sender.same_channel(&self.sender));
        if ours {
            running.remove(self.key)
        } else {
            None
        }
    }
}

impl<V> Drop for Running<'_, V> {
    fn drop(&mut self) {
        let _ = self.take();
    }
}

#[cfg(test)]
impl<V> Inflight<V> {
    /// Whether a lookup runs under `key` now. For a test to know a
    /// lookup it cannot await has ended.
    pub(crate) fn is_running(&self, key: &str) -> bool {
        self.running
            .lock()
            .expect("inflight map poisoned")
            .contains_key(key)
    }

    /// How many callers wait on the lookup running under `key`: zero
    /// when none runs. For a test to know a caller has joined a lookup
    /// before it lets the lookup answer.
    pub(crate) fn sharing(&self, key: &str) -> usize {
        self.running
            .lock()
            .expect("inflight map poisoned")
            .get(key)
            .map_or(0, broadcast::Sender::receiver_count)
    }
}

impl<V: Clone> Inflight<V> {
    /// Run `start` under `key`, or wait for the caller already running it
    /// and take a copy of its answer. A caller whose leader went away
    /// without answering runs the lookup itself.
    pub(crate) async fn run<F, Fut>(&self, key: String, start: F) -> V
    where
        F: FnOnce() -> Fut,
        Fut: Future<Output = V>,
    {
        self.run_joining(None, key, start).await
    }

    /// [`Inflight::run`], taking as well the answer of a lookup running
    /// under `join`: for a caller that may take that lookup's answer but
    /// must not hand its own to that lookup's callers, which keep to
    /// `join` and so never wait on a run under `key`. A run under
    /// `join` is preferred to one under `key`.
    pub(crate) async fn run_joining<F, Fut>(&self, join: Option<&str>, key: String, start: F) -> V
    where
        F: FnOnce() -> Fut,
        Fut: Future<Output = V>,
    {
        loop {
            let waiting = {
                let mut running = self.running.lock().expect("inflight map poisoned");
                let led = join
                    .and_then(|join| running.get(join))
                    .or_else(|| running.get(&key));
                match led {
                    Some(sender) => Ok(sender.subscribe()),
                    None => {
                        let sender = broadcast::channel(1).0;
                        running.insert(key.clone(), sender.clone());
                        Err(sender)
                    }
                }
            };
            match waiting {
                Ok(mut answer) => {
                    if let Ok(value) = answer.recv().await {
                        return value;
                    }
                    // The caller running it went away unanswered: ask again.
                }
                Err(sender) => {
                    let guard = Running {
                        running: &self.running,
                        key: &key,
                        sender,
                    };
                    let value = start().await;
                    // Off the map first, then answered: a caller arriving
                    // after this runs anew rather than waiting on a sender
                    // that has already spoken.
                    if let Some(sender) = guard.take() {
                        let _ = sender.send(value.clone());
                    }
                    return value;
                }
            }
        }
    }
}

#[cfg(test)]
#[path = "inflight_test.rs"]
mod tests;
