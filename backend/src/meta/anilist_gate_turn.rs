//! Whose turn a request takes ([`super`]): the class it counts as, the
//! rule that a retry or a spare request stands back while any other
//! request waits, and the
//! line each request sent logs, labelled by its [`Ask`]. Split from
//! [`super`] so each file stays inside the CRAP gate's per-file bar.

use std::future::Future;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::Duration;

use tokio::time::Instant;

use super::pace::{Class, Ledger, Pace};
use super::purpose::Ask;

tokio::task_local! {
    static CLASS: Class;
}

/// Run `f` with every AniList request it sends counted as
/// [`Class::Background`] — or as [`Class::Retry`] inside [`as_retry`],
/// or [`Class::Spare`] inside [`as_spare`], which a fill's own
/// background scope does not lift.
pub(crate) async fn in_background<F: Future>(f: F) -> F::Output {
    let class = match current_class() {
        held @ (Class::Retry | Class::Spare) => held,
        _ => Class::Background,
    };
    CLASS.scope(class, f).await
}

/// Run `f` with every AniList request it sends counted as
/// [`Class::Spare`], unless it runs for the viewer
/// ([`Class::Interactive`]) or as a retry, which keep their own class.
pub(crate) async fn as_spare<F: Future>(f: F) -> F::Output {
    let class = match current_class() {
        Class::Background => Class::Spare,
        other => other,
    };
    CLASS.scope(class, f).await
}

/// Run `f` with every AniList request it sends counted as
/// [`Class::Retry`].
pub(crate) async fn as_retry<F: Future>(f: F) -> F::Output {
    CLASS.scope(Class::Retry, f).await
}

/// `f`, with every AniList request it sends counted as `class` — for
/// work handed to a task of its own, which would otherwise count as
/// interactive whoever asked for it.
pub(crate) fn in_class<F: Future>(class: Class, f: F) -> impl Future<Output = F::Output> {
    CLASS.scope(class, f)
}

/// The class a request sent from here counts as.
pub(crate) fn current_class() -> Class {
    CLASS.try_with(|c| *c).unwrap_or(Class::Interactive)
}

/// The earliest a `class` request may leave: the ledger's answer, and
/// for a retry or a spare request no sooner than a moment from now
/// while a request of another class waits (`fresh_waiting`).
pub(super) fn ready_at(
    pace: &Pace,
    ledger: &Ledger,
    fresh_waiting: &AtomicUsize,
    class: Class,
    now: Instant,
) -> Instant {
    let at = ledger.ready_at(pace, class, now);
    if stands_back(class) && fresh_waiting.load(Ordering::SeqCst) > 0 {
        return at.max(now + pace.min_gap.max(RETRY_YIELD));
    }
    at
}

/// `at`, the earliest a `class` request may leave by [`ready_at`], held
/// for a spare request while a held-back fill ranks to go for its retry
/// (`retries_waiting`), until its run ends, unless the window leaves that
/// retry room after it: a moment, after which it looks again.
pub(super) fn beside_retries(
    pace: &Pace,
    ledger: &Ledger,
    retries_waiting: &AtomicUsize,
    class: Class,
    at: Instant,
    now: Instant,
) -> Instant {
    if class != Class::Spare || retries_waiting.load(Ordering::SeqCst) == 0 {
        return at;
    }
    // Held back, it looks again a moment later, as one standing back
    // does: the retry may be done by then.
    let moment = now + pace.min_gap.max(RETRY_YIELD);
    match pace.retry_capacity().checked_sub(1) {
        Some(room) if room > 0 => at.max(ledger.ready_at_within(pace, room, now).min(moment)),
        // A retry allowed one request a window: none is left beside it.
        _ => at.max(moment),
    }
}

/// Whether a `class` request stands back while another waits — and so
/// is not counted among those waiting, which nothing stands back for.
pub(crate) fn stands_back(class: Class) -> bool {
    matches!(class, Class::Retry | Class::Spare)
}

/// Counts a request among [`Gate::fresh_waiting`] while it waits.
pub(super) struct Waiting<'a>(&'a AtomicUsize);

impl<'a> Waiting<'a> {
    pub(super) fn new(count: &'a AtomicUsize) -> Self {
        count.fetch_add(1, Ordering::SeqCst);
        Self(count)
    }
}

impl Drop for Waiting<'_> {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Ordering::SeqCst);
    }
}

/// One line per request sent, at the default level so the app's log
/// accounts for every request of AniList's budget: what it is for, how
/// many shows it carries when it asks about shows — never which — its
/// class, how full the window it left in is — this send included —
/// against the capacity and the background share, how many of the
/// window's requests were retries, how long it waited for its turn in
/// the gate — not what a lane's lookups waited for it there before —
/// and whether a retry sent before it made it wait. What the split between
/// the classes is measured from. A refusal's retry is a send of its own
/// and logs its own line.
pub(super) fn sent(
    pace: &Pace,
    ask: Ask,
    class: Class,
    ledger: &Ledger,
    now: Instant,
    waited: Duration,
    behind_retry: bool,
) {
    // Displayed, so the label reads bare: `purpose=stills`.
    let purpose = ask.purpose.name();
    let in_window = ledger.in_window(pace, now);
    let retries_in_window = ledger.retries_in_window(pace, now);
    let waited_ms = u64::try_from(waited.as_millis()).unwrap_or(u64::MAX);
    let background_capacity = pace.capacity_for(Class::Background);
    // A request not about shows carries no count, rather than a zero
    // that would read as an empty page.
    if let Some(shows) = ask.shows {
        tracing::info!(
            provider = "anilist",
            %purpose,
            shows,
            ?class,
            in_window,
            retries_in_window,
            waited_ms,
            behind_retry,
            capacity = pace.capacity,
            background_capacity,
            "anilist request sent"
        );
        return;
    }
    tracing::info!(
        provider = "anilist",
        %purpose,
        ?class,
        in_window,
        retries_in_window,
        waited_ms,
        behind_retry,
        capacity = pace.capacity,
        background_capacity,
        "anilist request sent"
    );
}

/// How long a retry or a spare request stands back, at least, while
/// another request waits.
const RETRY_YIELD: Duration = Duration::from_millis(50);
