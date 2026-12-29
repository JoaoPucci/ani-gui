//! Whether a video source can be asked: its health.
//!
//! Each source has one record. It is up, or it is down since a
//! moment, with a count of strikes and the moment its next trial is
//! due. [`after`] moves the record on one outcome of a request to the
//! source's site, and [`standing`] reads it into whether the source
//! can be asked now. Both are pure: nothing here reads a clock, and
//! nothing runs on a timer. A trial happens when something a viewer
//! does asks a source whose trial is due, and only then; Settings'
//! Check asks whether or not one is due (below).
//!
//! What counts against a source is its site failing, and nothing
//! else ([`failure_of`]). Some failures take it down at once: the
//! network failed, its name did not resolve, or it refused the client.
//! Others may pass: a site that did not answer in time takes it down
//! after [`SLOW_TO_DOWN`] slow answers in a row, and a page that is
//! not the one asked for, or a server error, after [`MISSES_TO_DOWN`]
//! in a row. Only an answer breaks a run; a failure of another kind
//! in between does not, so a site that fails every request goes down.
//! Once down, only a failed trial is a strike: a failure before the
//! trial is due is the same outage as the failure that took it down,
//! mostly of a request sent while the source was up, and changes
//! nothing. Settings' Check, which the viewer may press whether or not
//! a trial is due, is read the same way: its answer brings the source
//! up, its failure strikes only when the trial was due, and a slow
//! answer to it is down at once
//! ([`crate::sources::registry::check::outcome_of`]).
//! An answer about the one thing asked for, a request the site
//! rejected and every failure of the app's own say nothing of the
//! site. So only [`crate::sources::SourceError::Unreachable`] carries
//! a failure here.
//!
//! The record is kept per source in the cache database ([`kept`],
//! [`record`]), in wall-clock seconds, so a source that was down when
//! the app closed is down when it opens again. A source with no
//! record is up, and an answer from a source that is up writes
//! nothing. A reading for the Settings list ([`kept_stamped`]) carries
//! a stamp that orders it among every other reading, so the page can
//! tell which of two rows of a source was read later.
//!
//! The machine knows sources only by their id, and names none.

use serde::{Deserialize, Serialize};

use crate::cache::{meta_cache_get, meta_cache_put, SqlitePool};
use crate::error::AniError;
use crate::sources::SourceId;

/// How many failures that may pass, in a row, take a source down.
pub const MISSES_TO_DOWN: u32 = 3;

/// How many slow answers in a row take a source down: one may be the
/// viewer's connection, or a moment's load.
pub const SLOW_TO_DOWN: u32 = 2;

/// The wait before the first trial of a source that went down, in
/// seconds. Each failed trial doubles it.
pub const FIRST_WAIT_SECS: u64 = 60;

/// The longest wait before a trial, in seconds.
pub const LONGEST_WAIT_SECS: u64 = 30 * 60;

/// One source's health.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum Health {
    /// It answers.
    Up {
        /// When it came up, in seconds since 1970-01-01: the trial
        /// that brought it back. Zero when it was never down.
        since: u64,
        /// The failures that may pass it has had in a row since its
        /// last answer.
        misses: u32,
        /// The slow answers it has had in a row since its last
        /// answer. A record written before slow answers were counted
        /// apart has none.
        #[serde(default)]
        slow: u32,
    },
    /// It does not answer, and is not asked until its trial is due.
    Down {
        /// When it went down, in seconds since 1970-01-01.
        since: u64,
        /// How many times it failed since: the failure that took it
        /// down, and each trial that failed after it.
        strikes: u32,
        /// When it may be tried again, in seconds since 1970-01-01.
        next_trial_at: u64,
    },
}

impl Default for Health {
    /// A source nothing is recorded of: up, and never down.
    fn default() -> Self {
        Self::Up {
            since: 0,
            misses: 0,
            slow: 0,
        }
    }
}

/// Whether a source can be asked now.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Standing {
    /// It can.
    Usable,
    /// It cannot: it is switched off, or down and not due a trial.
    Unusable,
    /// It is down and due a trial: something a viewer does may ask it.
    TrialDue,
}

/// How a request to a source's site failed, as its health reads it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Failure {
    /// The network failed, or the site refused the client: down at
    /// once.
    AtOnce,
    /// The site answered and could not be used, which may pass: down
    /// after [`MISSES_TO_DOWN`] in a row.
    InARow,
    /// The site did not answer in time, which may pass: down after
    /// [`SLOW_TO_DOWN`] in a row.
    Slow,
}

/// What one request to a source's site came to.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Outcome {
    /// The site answered: with what was asked for, or with its own
    /// "not here".
    Answered,
    /// The site failed.
    Failed(Failure),
}

/// Whether a source with `health` can be asked at `now`, switched off
/// when `off`.
///
/// A trial due further off than the longest wait was set by a clock
/// that has since gone back, and is due now: no record keeps a source
/// down for longer than the machine could have meant.
#[must_use]
pub const fn standing(off: bool, health: Health, now: u64) -> Standing {
    if off {
        return Standing::Unusable;
    }
    match health {
        Health::Up { .. } => Standing::Usable,
        Health::Down { next_trial_at, .. } => {
            if now >= next_trial_at || next_trial_at - now > LONGEST_WAIT_SECS {
                Standing::TrialDue
            } else {
                Standing::Unusable
            }
        }
    }
}

/// The wait before the trial after `strikes` failures: a minute after
/// the first, doubling with each, up to [`LONGEST_WAIT_SECS`].
#[must_use]
pub const fn backoff(strikes: u32) -> u64 {
    let doublings = strikes.saturating_sub(1);
    if doublings >= 5 {
        return LONGEST_WAIT_SECS;
    }
    let wait = FIRST_WAIT_SECS << doublings;
    if wait > LONGEST_WAIT_SECS {
        LONGEST_WAIT_SECS
    } else {
        wait
    }
}

/// The record after `outcome` at `now`.
#[must_use]
pub const fn after(health: Health, outcome: Outcome, now: u64) -> Health {
    match (health, outcome) {
        (Health::Up { since, .. }, Outcome::Answered) => Health::Up {
            since,
            misses: 0,
            slow: 0,
        },
        (Health::Down { .. }, Outcome::Answered) => Health::Up {
            since: now,
            misses: 0,
            slow: 0,
        },
        (
            Health::Up {
                since,
                misses,
                slow,
            },
            Outcome::Failed(Failure::InARow),
        ) if misses.saturating_add(1) < MISSES_TO_DOWN => Health::Up {
            since,
            misses: misses + 1,
            slow,
        },
        (
            Health::Up {
                since,
                misses,
                slow,
            },
            Outcome::Failed(Failure::Slow),
        ) if slow.saturating_add(1) < SLOW_TO_DOWN => Health::Up {
            since,
            misses,
            slow: slow + 1,
        },
        (Health::Up { .. }, Outcome::Failed(_)) => Health::Down {
            since: now,
            strikes: 1,
            next_trial_at: now.saturating_add(backoff(1)),
        },
        // A failure before the trial is due is the same outage, and no
        // trial: mostly of a request sent before the source went down.
        (Health::Down { .. }, Outcome::Failed(_))
            if !matches!(standing(false, health, now), Standing::TrialDue) =>
        {
            health
        }
        (Health::Down { since, strikes, .. }, Outcome::Failed(_)) => {
            let strikes = strikes.saturating_add(1);
            Health::Down {
                since,
                strikes,
                next_trial_at: now.saturating_add(backoff(strikes)),
            }
        }
    }
}

/// How `error`, from a request to a source's site, counts against the
/// source. `None` for a failure that says nothing of the site: an
/// answer about the one thing asked for (a 404, a 410), a request the
/// site rejected (a 400), and every failure that is the app's own (its
/// gate, its cache, its disk, its configuration). A kind of failure
/// not named here says nothing, so a new one cannot count against a
/// source by default.
///
/// The network's own kind cannot be told apart from the app failing
/// to start its transport, and counts as the site not answering. A
/// site out of time is a slow answer.
#[must_use]
pub const fn failure_of(error: &AniError) -> Option<Failure> {
    match error {
        AniError::Timeout => Some(Failure::Slow),
        AniError::Network | AniError::DnsFailed { .. } | AniError::RateLimited { .. } => {
            Some(Failure::AtOnce)
        }
        AniError::Upstream { status } if *status == 403 || *status == 429 => Some(Failure::AtOnce),
        AniError::Upstream { status } if *status >= 500 => Some(Failure::InARow),
        AniError::ParseFailed { .. } | AniError::StreamServerFailed { .. } => Some(Failure::InARow),
        _ => None,
    }
}

/// How long a record is kept: long past the longest wait, so a source
/// that stays down is still down when it is next asked, and a record
/// nothing writes again goes in the end.
const KEPT_SECS: u64 = 30 * 24 * 60 * 60;

/// The key of `id`'s record.
fn key(id: SourceId) -> String {
    format!("{}{}", crate::cache::families::SOURCE_HEALTH, id.label())
}

/// `id`'s health as recorded. A source with no record, or one that
/// cannot be read, is up.
#[must_use]
pub fn kept(pool: &SqlitePool, id: SourceId) -> Health {
    meta_cache_get(pool, &key(id))
        .ok()
        .flatten()
        .and_then(|body| serde_json::from_str(&body).ok())
        .unwrap_or_default()
}

/// One read and write of a record at a time in this process, so two
/// requests that fail together are each read against the record the
/// other left.
static WRITING: std::sync::Mutex<()> = std::sync::Mutex::new(());

/// Whether a failure of a request made for `class` may count against
/// the site it asked: only one a viewer waits on
/// ([`RequestClass::waited_on`]). A card's check (Home's rows, the
/// search page, a show page's related list, Continue's check), a play
/// the app prepares (the player's next episode, an episode a page
/// warms ahead of a click, the dub's sampled check) and the quiet
/// check that settles a guessed Continue card have nobody waiting on
/// them, and rest no site. A site answering one still counts as an
/// answer.
///
/// [`RequestClass::waited_on`]: crate::sources::RequestClass::waited_on
#[must_use]
pub const fn failure_counts(class: crate::sources::RequestClass) -> bool {
    class.waited_on()
}

/// Whether a request cut past its budget is a slow answer of the
/// source's site ([`Failure::Slow`]): only a request that may ask the site
/// ([`crate::sources::SiteAccess::Open`]) and that a viewer waits on
/// ([`failure_counts`]). A request nobody waits on rests no site, and a
/// paced one, which nobody waits on, may have spent its budget held by
/// the app's own pacing; a closed one asked no site.
#[must_use]
pub const fn cut_is_failure(cx: crate::sources::Cx) -> bool {
    failure_counts(cx.class) && matches!(cx.site, crate::sources::SiteAccess::Open)
}

/// Record `outcome` of a request to `id`'s site at `now`. Nothing is
/// written when the record does not change.
pub fn record(pool: &SqlitePool, id: SourceId, outcome: Outcome, now: u64) {
    let _turn = WRITING
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    let was = kept(pool, id);
    let next = after(was, outcome, now);
    if next == was {
        return;
    }
    let written = serde_json::to_string(&next)
        .ok()
        .is_some_and(|body| meta_cache_put(pool, &key(id), &body, KEPT_SECS).is_ok());
    if !written {
        tracing::debug!(source = id.label(), "sources: health not recorded");
    }
}

#[path = "health_stamp.rs"]
mod stamp;
pub use stamp::{kept_stamped, next_stamp};

#[cfg(test)]
#[path = "health_test.rs"]
mod tests;

#[cfg(test)]
#[path = "health_prop_test.rs"]
mod prop_tests;

#[cfg(test)]
#[path = "health_model_test.rs"]
mod model_tests;
