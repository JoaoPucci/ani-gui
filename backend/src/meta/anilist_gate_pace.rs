//! The gate's scheduling: who is asking, the pace a host's budget is
//! spent at, and the ledger that schedules against it. Split from
//! [`super`] so each file stays inside the CRAP gate's per-file bar.

use std::collections::VecDeque;
use std::time::Duration;

use tokio::time::Instant;

/// How many least gaps a spare request leaves after the last request:
/// sent in the middle of a burst, it would hold each request asked just
/// after it back a gap, and a background fill near the end of its wait
/// past it.
pub(crate) const SPARE_QUIET_GAPS: u32 = 4;

/// Who is waiting for an answer.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Class {
    /// What the user is looking at or did: the default.
    Interactive,
    /// A fill the page renders without: thumbnails, banners, the
    /// airing seeds a warm writes.
    Background,
    /// A background fill the gate held back, sent again once the pause
    /// ended (`commands::held_fill`). Ranks after every other request
    /// but a spare one, which never takes the last turn a waiting retry
    /// has: a run of retries keeping the window at their share holds
    /// spare requests back until it ends.
    Retry,
    /// Background work that only feeds other work: the grouping read,
    /// which AniList media record a show's MyAnimeList id and which
    /// Kitsu entries are filed on it, and the lookup of a show's
    /// MyAnimeList number, when a list's warm or any background read of
    /// where a show is filed asks them — a card's check is one; the
    /// same reads made for the viewer keep their own class. It takes
    /// spare turns only: it stands back while any other request waits,
    /// leaves the room a waiting retry of a held-back fill needs, leaves
    /// only in a quiet gate — a
    /// second after the last request was answered, or left if it is
    /// still out — never counts as waiting itself, and leaves the
    /// background fills the reserve of their share, so the stills,
    /// banners and airing seeds the screen shows go first. The gate
    /// lets it wait up to a window for its turn rather than turn it
    /// away; a caller with a budget of its own, as a card's check has,
    /// still gives up at that budget.
    Spare,
}

/// How a gate spends its host's budget.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct Pace {
    /// The span the capacity is counted over.
    pub window: Duration,
    /// Requests allowed to leave in any one window.
    pub capacity: usize,
    /// Of the capacity, what background fills may not use.
    pub reserve: usize,
    /// The least time between two requests, against a burst limiter.
    pub min_gap: Duration,
    /// The cool-down a refusal without a usable `Retry-After` gets.
    pub default_cool_down: Duration,
    /// How long an interactive caller may wait for its turn.
    pub interactive_wait: Duration,
    /// How long a background caller may wait for its turn.
    pub background_wait: Duration,
}

/// AniList's budget: 25 a minute against its degraded 30, a quarter
/// second apart, five of each minute held for the user. A refusal
/// with no wait is AniList's documented one-minute timeout. An
/// interactive read waits up to three seconds — the retry cap the
/// public transport has always had — and a background fill one: under
/// the two seconds the episode page gives its thumbnail backfill, so a
/// turn is never taken for a request the page has stopped waiting for.
pub(crate) const ANILIST: Pace = Pace {
    window: Duration::from_secs(60),
    capacity: 25,
    reserve: 5,
    min_gap: Duration::from_millis(250),
    default_cool_down: Duration::from_secs(60),
    interactive_wait: Duration::from_secs(3),
    background_wait: Duration::from_secs(1),
};

impl Pace {
    pub(super) fn wait_for(&self, class: Class) -> Duration {
        match class {
            Class::Interactive => self.interactive_wait,
            Class::Background | Class::Retry => self.background_wait,
            // Its turn is never long past a window away, and waiting it
            // out costs AniList nothing. A caller bounded by a budget of
            // its own stops waiting at that budget.
            Class::Spare => self.window,
        }
    }

    pub(super) fn capacity_for(&self, class: Class) -> usize {
        match class {
            Class::Interactive => self.capacity,
            Class::Background => self.capacity.saturating_sub(self.reserve),
            Class::Spare => self
                .capacity_for(Class::Background)
                .saturating_sub(self.reserve),
            Class::Retry => return self.retry_capacity(),
        }
        .max(1)
    }

    /// Of the window, what a retry of a held-back fill may use: half
    /// of the background share, so a retry never fills the window a
    /// pause just emptied, and the fills of the page the user is on —
    /// and the reserve beside them — keep the rest.
    pub(crate) fn retry_capacity(&self) -> usize {
        (self.capacity_for(Class::Background) / 2).max(1)
    }
}

/// What a gate remembers: when its recent requests left, and the
/// instant before which nothing may.
#[derive(Debug, Default)]
pub(crate) struct Ledger {
    sent: VecDeque<Instant>,
    not_before: Option<Instant>,
    /// When the recent retries left, for the log: how many of the
    /// window's requests were retries.
    retries: VecDeque<Instant>,
}

impl Ledger {
    /// The earliest instant at or after `now` a request of `class` may
    /// leave: past the cool-down, [`Pace::min_gap`] after the last
    /// request, and late enough that the window ending then holds
    /// fewer requests than the class may send in it. A spare request
    /// waits for a quiet gate besides: [`SPARE_QUIET_GAPS`] gaps after
    /// the last request counted — from its answer once settled
    /// ([`Ledger::settle`]) — never more than half a window, so its turn
    /// still comes inside its wait.
    pub(crate) fn ready_at(&self, pace: &Pace, class: Class, now: Instant) -> Instant {
        let at = self.ready_at_within(pace, pace.capacity_for(class), now);
        match (class, self.sent.back()) {
            (Class::Spare, Some(&last)) => {
                at.max(last + (pace.min_gap * SPARE_QUIET_GAPS).min(pace.window / 2))
            }
            _ => at,
        }
    }

    /// [`Ledger::ready_at`] for a sender allowed `cap` requests in a
    /// window.
    pub(crate) fn ready_at_within(&self, pace: &Pace, cap: usize, now: Instant) -> Instant {
        let cap = cap.max(1);
        let mut at = now;
        if let Some(not_before) = self.not_before {
            at = at.max(not_before);
        }
        if let Some(&last) = self.sent.back() {
            at = at.max(last + pace.min_gap);
        }
        if self.sent.len() >= cap {
            at = at.max(self.sent[self.sent.len() - cap] + pace.window);
        }
        at
    }

    /// How many of the requests sent are still counted in the window
    /// that ends at `now`.
    pub(crate) fn in_window(&self, pace: &Pace, now: Instant) -> usize {
        self.sent.iter().filter(|&&s| s + pace.window > now).count()
    }

    /// A request left at `at`. Only the last `capacity` sends can bound
    /// a later one, so older ones are dropped.
    pub(crate) fn record_send(&mut self, pace: &Pace, at: Instant) {
        self.sent.push_back(at);
        while self.sent.len() > pace.capacity.max(1) {
            self.sent.pop_front();
        }
    }

    /// The request that left at `sent` was answered (or failed) at
    /// `done`: it is counted from then on. One still in flight, or
    /// dropped before its answer, stays counted from when it left. AniList counts a request
    /// when it arrives, which is after it left by however long the
    /// connection took; counting it from its answer keeps the window
    /// this side ends no earlier than the one AniList keeps.
    pub(crate) fn settle(&mut self, sent: Instant, done: Instant) {
        let Some(i) = self.sent.iter().position(|&s| s == sent) else {
            return;
        };
        self.sent.remove(i);
        let at = self.sent.partition_point(|&s| s <= done);
        self.sent.insert(at, done.max(sent));
        if let Some(r) = self.retries.iter_mut().find(|r| **r == sent) {
            *r = done.max(sent);
        }
    }

    /// Nothing may leave before `until`. A cool-down already running
    /// past it stands.
    pub(crate) fn cool_down(&mut self, until: Instant) {
        self.not_before = Some(self.not_before.map_or(until, |nb| nb.max(until)));
    }
}

#[path = "anilist_gate_retries.rs"]
mod retries;

#[cfg(test)]
#[path = "anilist_gate_prop_test.rs"]
mod prop_tests;
