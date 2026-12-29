//! The health machine held to a reference model.
//!
//! The model is the machine as its documentation tells it, written
//! another way: a run of slow answers and a run of other failures that
//! may pass, both broken only by an answer; once down, the moment it
//! went down, how many of its trials have failed since (the failure
//! that took it down counted as the first), and when the last did, the
//! wait from then a minute doubled per failure past the first, up to
//! half an hour. A failure before the trial is due is the same outage
//! and changes nothing. A trial set further off than the longest wait was set
//! by a clock since stepped back, and is due.
//!
//! Every sequence of up to [`DEPTH`] events from a source nothing is
//! recorded of is walked, and after each event the record and the
//! source's standing are compared with the model's. The sampled check
//! after it runs longer sequences through the cache itself, a restart
//! reopening the database the way a launch does, with the outcomes the
//! app reads of a site's errors ([`failure_of`]), of a play's
//! request cut past its budget, and of Settings' Check's answer. It
//! records through this module, not through a source: that a card's
//! check records nothing is the sources' own tests'.

use std::collections::HashSet;

use super::*;
use crate::error::AniError;
use crate::sources::registry::ORDER;
use crate::sources::{Cx, RequestClass, SiteAccess};
use proptest::prelude::*;

/// The model's record of one source.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
struct Model {
    /// When it last came back up; zero if it never went down.
    up_since: u64,
    /// Slow answers since its last answer.
    slow_run: u32,
    /// Other failures that may pass since its last answer.
    miss_run: u32,
    /// While down: when it went down, how many failures since (that one
    /// and each failed trial), and when the last of them was.
    down: Option<(u64, u32, u64)>,
}

impl Model {
    const FRESH: Self = Self {
        up_since: 0,
        slow_run: 0,
        miss_run: 0,
        down: None,
    };

    /// The wait after `failures` failures: one minute, doubled for each
    /// failure past the first, never past half an hour.
    fn wait(failures: u32) -> u64 {
        let doubled = 2u64.saturating_pow(failures.saturating_sub(1));
        60u64.saturating_mul(doubled).min(1_800)
    }

    fn trial_at(self) -> Option<u64> {
        self.down
            .map(|(_, failures, last)| last.saturating_add(Self::wait(failures)))
    }

    fn answered(self, now: u64) -> Self {
        Self {
            up_since: if self.down.is_some() {
                now
            } else {
                self.up_since
            },
            ..Self::FRESH
        }
    }

    fn failed(self, failure: Failure, now: u64) -> Self {
        // Down, only a failed trial is one more. A failure before the
        // trial is due is the same outage, mostly of a request sent
        // before the source went down, and changes nothing.
        if let Some((since, failures, _)) = self.down {
            if self.standing(now) != Standing::TrialDue {
                return self;
            }
            return Self {
                down: Some((since, failures + 1, now)),
                ..self
            };
        }
        let next = match failure {
            Failure::AtOnce => self,
            Failure::Slow => Self {
                slow_run: self.slow_run + 1,
                ..self
            },
            Failure::InARow => Self {
                miss_run: self.miss_run + 1,
                ..self
            },
        };
        let goes_down = failure == Failure::AtOnce || next.slow_run >= 2 || next.miss_run >= 3;
        if goes_down {
            Self {
                down: Some((now, 1, now)),
                ..next
            }
        } else {
            next
        }
    }

    fn record(self) -> Health {
        match self.down {
            None => Health::Up {
                since: self.up_since,
                misses: self.miss_run,
                slow: self.slow_run,
            },
            Some((since, failures, _)) => Health::Down {
                since,
                strikes: failures,
                next_trial_at: self.trial_at().unwrap_or_default(),
            },
        }
    }

    fn standing(self, now: u64) -> Standing {
        match self.trial_at() {
            None => Standing::Usable,
            Some(at) if now >= at || at - now > 1_800 => Standing::TrialDue,
            Some(_) => Standing::Unusable,
        }
    }
}

/// What can happen to a source between two readings of its standing.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Event {
    Answered,
    Failed(Failure),
    /// Time passes up to its trial's moment (a second, if none is set
    /// ahead).
    ToTrial,
    /// Time passes to a second short of its trial (a second, if that
    /// is not ahead).
    ShortOfTrial,
    /// The clock is set back a second.
    BackASecond,
    /// The clock is set back an hour.
    BackAnHour,
    /// The app closes and opens again: the record is what was written.
    Restart,
}

const EVENTS: [Event; 9] = [
    Event::Answered,
    Event::Failed(Failure::AtOnce),
    Event::Failed(Failure::InARow),
    Event::Failed(Failure::Slow),
    Event::ToTrial,
    Event::ShortOfTrial,
    Event::BackASecond,
    Event::BackAnHour,
    Event::Restart,
];

/// The longest sequence walked.
const DEPTH: usize = 11;

/// The clock at the start, far enough from zero for every step back.
const START: u64 = 1_000_000;

/// `now` after `event`, the model saying when the trial is.
fn clock(event: Event, model: Model, now: u64) -> u64 {
    let ahead = model.trial_at().filter(|at| *at > now);
    match event {
        Event::ToTrial => ahead.unwrap_or(now + 1),
        Event::ShortOfTrial => ahead
            .filter(|at| *at > now + 1)
            .map_or(now + 1, |at| at - 1),
        Event::BackASecond => now - 1,
        Event::BackAnHour => now - 3_600,
        _ => now,
    }
}

/// The record as a restart reads it: what [`record`] writes, read the
/// way [`kept`] reads it.
fn reread(health: Health) -> Health {
    let body = serde_json::to_string(&health).expect("a record writes");
    serde_json::from_str(&body).expect("a record reads")
}

fn step(health: Health, model: Model, now: u64, event: Event) -> (Health, Model, u64) {
    let now = clock(event, model, now);
    match event {
        Event::Answered => (
            after(health, Outcome::Answered, now),
            model.answered(now),
            now,
        ),
        Event::Failed(failure) => (
            after(health, Outcome::Failed(failure), now),
            model.failed(failure, now),
            now,
        ),
        Event::Restart => (reread(health), model, now),
        _ => (health, model, now),
    }
}

/// A record as a key, for the walk's set of states already seen.
fn key(health: Health) -> (bool, u64, u32, u32, u64) {
    match health {
        Health::Up {
            since,
            misses,
            slow,
        } => (true, since, misses, slow, 0),
        Health::Down {
            since,
            strikes,
            next_trial_at,
        } => (false, since, strikes, 0, next_trial_at),
    }
}

type Seen = HashSet<((bool, u64, u32, u32, u64), Model, u64, usize)>;

/// Walks every sequence from (`health`, `model`, `now`) with `left`
/// events to go. A state seen before with as many to go is skipped: the
/// machine and the model are pure, so what follows it is what followed
/// it then. Counts the states compared.
fn walk(
    health: Health,
    model: Model,
    now: u64,
    left: usize,
    path: &mut Vec<Event>,
    seen: &mut Seen,
) -> usize {
    assert_eq!(health, model.record(), "the record after {path:?} at {now}");
    assert_eq!(
        standing(false, health, now),
        model.standing(now),
        "the standing after {path:?} at {now}: {health:?}"
    );
    assert_eq!(standing(true, health, now), Standing::Unusable, "{path:?}");
    if !seen.insert((key(health), model, now, left)) || left == 0 {
        return 1;
    }
    let mut compared = 1;
    for event in EVENTS {
        let (health, model, now) = step(health, model, now, event);
        path.push(event);
        compared += walk(health, model, now, left - 1, path, seen);
        path.pop();
    }
    compared
}

#[test]
fn the_machine_agrees_with_the_model_over_every_sequence_of_up_to_eleven_events() {
    let mut seen = Seen::new();
    let compared = walk(
        Health::default(),
        Model::FRESH,
        START,
        DEPTH,
        &mut Vec::new(),
        &mut seen,
    );
    // The walk reached the states it is meant to: among them a source
    // down six times over, waiting the longest wait.
    assert!(
        seen.iter()
            .any(|((up, _, strikes, _, _), _, _, _)| !up && *strikes >= 6),
        "no sequence reached the longest wait"
    );
    assert!(compared > 100_000, "{compared} states compared");
}

/// What the sampled check puts to a source.
#[derive(Debug, Clone)]
enum Put {
    /// The site's answer to a request: an answer, or its error.
    Site(Result<(), AniError>),
    /// A request cut past its budget.
    Cut(Cx),
    /// Settings' Check, with the site's answer to it.
    Check(Result<(), AniError>),
    /// Time passes, in seconds.
    Pass(u64),
    /// The clock is set back, in seconds.
    Back(u64),
    /// The app closes and opens again.
    Restart,
}

fn error() -> impl Strategy<Value = AniError> {
    prop_oneof![
        Just(AniError::Timeout),
        Just(AniError::Network),
        Just(AniError::DnsFailed {
            host: "site.invalid".into()
        }),
        Just(AniError::Upstream { status: 403 }),
        Just(AniError::Upstream { status: 429 }),
        Just(AniError::Upstream { status: 500 }),
        Just(AniError::Upstream { status: 503 }),
        Just(AniError::RateLimited {
            retry_after_secs: None,
            refused_by: None,
        }),
        Just(AniError::StreamServerFailed {
            stage: "embed",
            host: None,
        }),
        Just(AniError::ParseFailed {
            detail: "not the page asked for".into()
        }),
        Just(AniError::Upstream { status: 404 }),
        Just(AniError::Upstream { status: 400 }),
        Just(AniError::GateRefused),
        Just(AniError::Cache),
    ]
}

fn answer() -> impl Strategy<Value = Result<(), AniError>> {
    prop_oneof![Just(Ok(())), error().prop_map(Err)]
}

fn cx() -> impl Strategy<Value = Cx> {
    let class = prop_oneof![
        Just(RequestClass::ViewerPlay),
        Just(RequestClass::Preparing),
        Just(RequestClass::ShowPage),
        Just(RequestClass::CardCheck),
        Just(RequestClass::Recheck),
        Just(RequestClass::QuietRecheck),
    ];
    let site = prop_oneof![Just(SiteAccess::Open), Just(SiteAccess::Closed)];
    (class, site).prop_map(|(class, site)| Cx { class, site })
}

fn put() -> impl Strategy<Value = Put> {
    prop_oneof![
        4 => answer().prop_map(Put::Site),
        2 => cx().prop_map(Put::Cut),
        1 => answer().prop_map(Put::Check),
        3 => (0u64..4_000).prop_map(Put::Pass),
        1 => (0u64..7_200).prop_map(Put::Back),
        1 => Just(Put::Restart),
    ]
}

/// What the model makes of a site's error: `None` when it says nothing
/// of the site.
fn model_failure(error: &AniError) -> Option<Failure> {
    match error {
        AniError::Timeout => Some(Failure::Slow),
        AniError::Network | AniError::DnsFailed { .. } | AniError::RateLimited { .. } => {
            Some(Failure::AtOnce)
        }
        AniError::Upstream { status: 403 | 429 } => Some(Failure::AtOnce),
        AniError::Upstream { status: 500 | 503 }
        | AniError::ParseFailed { .. }
        | AniError::StreamServerFailed { .. } => Some(Failure::InARow),
        _ => None,
    }
}

/// The model after `put` at `now`.
fn model_after(model: Model, put: &Put, now: u64) -> Model {
    let failed = |failure| model.failed(failure, now);
    match put {
        Put::Site(Ok(())) => model.answered(now),
        Put::Site(Err(error)) => model_failure(error).map_or(model, failed),
        // Only a viewer's own wait out of time is the site's: a request
        // nobody waits on, or one closed to the site, is not.
        Put::Cut(cx) => {
            let unwaited = matches!(
                cx.class,
                RequestClass::CardCheck | RequestClass::Preparing | RequestClass::QuietRecheck
            );
            if !unwaited && cx.site == SiteAccess::Open {
                failed(Failure::Slow)
            } else {
                model
            }
        }
        // The check a viewer asked for: out of time is down at once, and
        // any refusal of the request is the site answering.
        Put::Check(Ok(())) => model.answered(now),
        Put::Check(Err(error)) => match model_failure(error) {
            Some(Failure::Slow) => failed(Failure::AtOnce),
            Some(failure) => failed(failure),
            None if matches!(error, AniError::Upstream { .. }) => model.answered(now),
            None => model,
        },
        Put::Pass(_) | Put::Back(_) | Put::Restart => model,
    }
}

/// What is recorded of `put`: a site's answer read as any request's
/// is, a cut as a play does, a check as Settings does.
fn put_to(pool: &crate::cache::SqlitePool, put: &Put, now: u64) {
    let id = ORDER[0];
    match put {
        Put::Site(Ok(())) => record(pool, id, Outcome::Answered, now),
        Put::Site(Err(error)) => {
            if let Some(failure) = failure_of(error) {
                record(pool, id, Outcome::Failed(failure), now);
            }
        }
        Put::Cut(cx) => {
            if cut_is_failure(*cx) {
                record(pool, id, Outcome::Failed(Failure::Slow), now);
            }
        }
        Put::Check(answer) => {
            if let Some(outcome) = crate::sources::registry::check::outcome_of(answer) {
                record(pool, id, outcome, now);
            }
        }
        Put::Pass(_) | Put::Back(_) | Put::Restart => {}
    }
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(64))]

    /// Through the cache, over a restart, with what the app reads of a
    /// site's errors, a play's cut and Settings' Check, the kept record
    /// and the standing read from it are the model's.
    #[test]
    fn the_kept_record_follows_the_model_through_the_cache_and_restarts(
        puts in proptest::collection::vec(put(), 0..=40),
    ) {
        let dir = tempfile::TempDir::new().expect("scratch");
        let path = dir.path().join("cache.db");
        let mut pool = crate::cache::open_pool(&path).expect("cache");
        let (mut model, mut now) = (Model::FRESH, START);
        for (i, put) in puts.iter().enumerate() {
            match put {
                Put::Pass(secs) => now += secs,
                Put::Back(secs) => now -= secs,
                Put::Restart => {
                    drop(pool);
                    pool = crate::cache::open_pool_reclaiming(&path).expect("cache again").0;
                }
                _ => {}
            }
            put_to(&pool, put, now);
            model = model_after(model, put, now);
            let health = kept(&pool, ORDER[0]);
            prop_assert_eq!(health, model.record(), "after {:?} at {}", &puts[..=i], now);
            prop_assert_eq!(standing(false, health, now), model.standing(now), "after {:?}", &puts[..=i]);
        }
    }
}
