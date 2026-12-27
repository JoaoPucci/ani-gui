//! A source's health: the machine that says whether it can be asked,
//! and the record the cache keeps of it.

use super::*;
use crate::error::AniError;
use crate::sources::registry::ORDER;

const MIN: u64 = 60;

fn down(since: u64, strikes: u32, next_trial_at: u64) -> Health {
    Health::Down {
        since,
        strikes,
        next_trial_at,
    }
}

#[test]
fn a_source_nothing_is_recorded_of_is_up_and_usable() {
    assert_eq!(
        Health::default(),
        Health::Up {
            since: 0,
            misses: 0,
            slow: 0
        }
    );
    assert_eq!(standing(false, Health::default(), 1_000), Standing::Usable);
}

#[test]
fn a_switched_off_source_is_unusable_whatever_its_health() {
    for health in [Health::default(), down(10, 1, 70), down(10, 3, 5)] {
        assert_eq!(standing(true, health, 1_000), Standing::Unusable);
    }
}

#[test]
fn a_site_unreachable_or_refusing_is_down_at_once() {
    let after_it = after(Health::default(), Outcome::Failed(Failure::AtOnce), 1_000);
    assert_eq!(after_it, down(1_000, 1, 1_000 + MIN));
    assert_eq!(standing(false, after_it, 1_000), Standing::Unusable);
}

#[test]
fn three_failures_in_a_row_that_may_pass_take_a_source_down() {
    let once = after(Health::default(), Outcome::Failed(Failure::InARow), 1);
    assert_eq!(
        once,
        Health::Up {
            since: 0,
            misses: 1,
            slow: 0
        }
    );
    assert_eq!(standing(false, once, 1), Standing::Usable);
    let twice = after(once, Outcome::Failed(Failure::InARow), 2);
    assert_eq!(standing(false, twice, 2), Standing::Usable);
    let thrice = after(twice, Outcome::Failed(Failure::InARow), 3);
    assert_eq!(thrice, down(3, 1, 3 + MIN));
}

#[test]
fn an_answer_between_two_such_failures_starts_the_count_again() {
    let once = after(Health::default(), Outcome::Failed(Failure::InARow), 1);
    let twice = after(once, Outcome::Failed(Failure::InARow), 2);
    let answered = after(twice, Outcome::Answered, 3);
    assert_eq!(
        answered,
        Health::Up {
            since: 0,
            misses: 0,
            slow: 0
        }
    );
    let again = after(answered, Outcome::Failed(Failure::InARow), 4);
    assert_eq!(standing(false, again, 4), Standing::Usable);
}

#[test]
fn two_slow_answers_in_a_row_take_a_source_down() {
    let once = after(Health::default(), Outcome::Failed(Failure::Slow), 1);
    assert_eq!(
        once,
        Health::Up {
            since: 0,
            misses: 0,
            slow: 1
        }
    );
    assert_eq!(standing(false, once, 1), Standing::Usable);
    let twice = after(once, Outcome::Failed(Failure::Slow), 2);
    assert_eq!(twice, down(2, 1, 2 + MIN));
}

#[test]
fn an_answer_between_two_slow_answers_starts_the_count_again() {
    let once = after(Health::default(), Outcome::Failed(Failure::Slow), 1);
    let answered = after(once, Outcome::Answered, 2);
    assert_eq!(answered, Health::default());
    let again = after(answered, Outcome::Failed(Failure::Slow), 3);
    assert_eq!(standing(false, again, 3), Standing::Usable);
}

#[test]
fn a_failure_of_another_kind_between_two_slow_answers_does_not_break_the_run() {
    // A site that fails every request goes down, however its failures
    // alternate.
    let slow = after(Health::default(), Outcome::Failed(Failure::Slow), 1);
    let missed = after(slow, Outcome::Failed(Failure::InARow), 2);
    assert_eq!(
        missed,
        Health::Up {
            since: 0,
            misses: 1,
            slow: 1
        }
    );
    let again = after(missed, Outcome::Failed(Failure::Slow), 3);
    assert_eq!(again, down(3, 1, 3 + MIN));
}

#[test]
fn a_record_written_before_slow_answers_were_counted_reads_with_none() {
    let read: Health =
        serde_json::from_str(r#"{"Up":{"since":5,"misses":1}}"#).expect("an old record");
    assert_eq!(
        read,
        Health::Up {
            since: 5,
            misses: 1,
            slow: 0
        }
    );
}

#[test]
fn a_down_source_waits_for_its_trial_and_is_then_due_one() {
    let health = down(1_000, 1, 1_060);
    assert_eq!(standing(false, health, 1_000), Standing::Unusable);
    assert_eq!(standing(false, health, 1_059), Standing::Unusable);
    assert_eq!(standing(false, health, 1_060), Standing::TrialDue);
    assert_eq!(standing(false, health, 9_999), Standing::TrialDue);
}

#[test]
fn each_failed_trial_doubles_the_wait_from_a_minute_to_half_an_hour() {
    let waits: Vec<u64> = (1..=8).map(backoff).collect();
    assert_eq!(
        waits,
        [
            MIN,
            2 * MIN,
            4 * MIN,
            8 * MIN,
            16 * MIN,
            30 * MIN,
            30 * MIN,
            30 * MIN
        ]
    );
    assert_eq!(backoff(0), MIN);
    assert_eq!(backoff(u32::MAX), 30 * MIN);

    let mut health = after(Health::default(), Outcome::Failed(Failure::AtOnce), 0);
    for strikes in 2..=7 {
        let Health::Down {
            next_trial_at: now, ..
        } = health
        else {
            panic!("up again: {health:?}");
        };
        // Any kind of failure on a trial is a strike: a trial out of
        // time too, the site already rested once.
        let kind = match strikes % 3 {
            0 => Failure::Slow,
            1 => Failure::InARow,
            _ => Failure::AtOnce,
        };
        health = after(health, Outcome::Failed(kind), now);
        assert_eq!(health, down(0, strikes, now + backoff(strikes)));
    }
}

#[test]
fn a_trial_that_is_answered_brings_the_source_up_from_then() {
    let health = down(100, 4, 900);
    assert_eq!(
        after(health, Outcome::Answered, 950),
        Health::Up {
            since: 950,
            misses: 0,
            slow: 0
        }
    );
}

#[test]
fn a_clock_set_back_does_not_hold_a_source_down_past_the_longest_wait() {
    // Set down with the clock a day ahead, then read with it right:
    // the trial is "due" a day off, which no wait is.
    let health = down(86_400, 1, 86_400 + MIN);
    assert_eq!(standing(false, health, 1_000), Standing::TrialDue);
    // A wait inside the longest one still holds.
    assert_eq!(
        standing(false, down(0, 6, 1_000 + 30 * MIN), 1_000),
        Standing::Unusable
    );
}

#[test]
fn which_failures_are_the_sites_and_how_soon_they_take_it_down() {
    let at_once = [
        AniError::Network,
        AniError::DnsFailed {
            host: "site.invalid".into(),
        },
        AniError::Upstream { status: 403 },
        AniError::Upstream { status: 429 },
        AniError::RateLimited {
            retry_after_secs: None,
            refused_by: None,
        },
    ];
    for error in &at_once {
        assert_eq!(failure_of(error), Some(Failure::AtOnce), "{error:?}");
    }
    let in_a_row = [
        AniError::ParseFailed {
            detail: "a page that is not the one asked for".into(),
        },
        AniError::Upstream { status: 500 },
        AniError::Upstream { status: 503 },
    ];
    for error in &in_a_row {
        assert_eq!(failure_of(error), Some(Failure::InARow), "{error:?}");
    }
    // A site out of time answered slowly, which may be the viewer's
    // connection or a moment's load.
    assert_eq!(failure_of(&AniError::Timeout), Some(Failure::Slow));
    // The site answering about the one thing asked, and the app's own
    // failures, say nothing of the site.
    let neither = [
        AniError::Upstream { status: 404 },
        AniError::Upstream { status: 410 },
        AniError::Upstream { status: 400 },
        AniError::GateRefused,
        AniError::Cache,
        AniError::Io,
        AniError::Config,
        AniError::TransferTimeout,
        AniError::NoResults,
    ];
    for error in &neither {
        assert_eq!(failure_of(error), None, "{error:?}");
    }
}

fn pool() -> crate::cache::SqlitePool {
    crate::cache::open_in_memory().expect("in-memory cache")
}

#[test]
fn an_answer_from_a_source_that_is_up_writes_nothing() {
    let pool = pool();
    record(&pool, ORDER[0], Outcome::Answered, 1_000);
    let rows = crate::cache::meta_cache_entries_prefix(&pool, "").expect("rows");
    assert!(rows.is_empty(), "{rows:?}");
    assert_eq!(kept(&pool, ORDER[0]), Health::default());
}

#[test]
fn each_source_keeps_a_record_of_its_own() {
    let pool = pool();
    record(&pool, ORDER[0], Outcome::Failed(Failure::AtOnce), 1_000);
    assert_eq!(kept(&pool, ORDER[0]), down(1_000, 1, 1_000 + MIN));
    assert_eq!(kept(&pool, ORDER[1]), Health::default());
    record(&pool, ORDER[0], Outcome::Answered, 1_100);
    assert_eq!(
        kept(&pool, ORDER[0]),
        Health::Up {
            since: 1_100,
            misses: 0,
            slow: 0
        }
    );
}

#[test]
fn a_record_is_written_in_wall_clock_seconds_and_a_restart_starts_down() {
    let dir = tempfile::TempDir::new().expect("scratch");
    let path = dir.path().join("cache.db");
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .expect("after 1970")
        .as_secs();
    {
        let pool = crate::cache::open_pool(&path).expect("cache");
        record(&pool, ORDER[1], Outcome::Failed(Failure::AtOnce), now);
    }
    // The launch's own opening, which drops every row no family of
    // this build declares.
    let (pool, _) = crate::cache::open_pool_reclaiming(&path).expect("cache again");
    assert_eq!(kept(&pool, ORDER[1]), down(now, 1, now + MIN));
    assert_eq!(
        standing(false, kept(&pool, ORDER[1]), now),
        Standing::Unusable
    );
}

#[test]
fn a_record_that_cannot_be_read_is_taken_for_a_source_that_is_up() {
    let pool = pool();
    record(&pool, ORDER[0], Outcome::Failed(Failure::AtOnce), 1_000);
    let key = crate::cache::meta_cache_entries_prefix(&pool, "")
        .expect("rows")
        .remove(0)
        .0;
    crate::cache::meta_cache_put(&pool, &key, "not a record", 3_600).expect("spoil");
    assert_eq!(kept(&pool, ORDER[0]), Health::default());
}

#[test]
fn each_reading_of_a_record_is_stamped_past_every_reading_before_it() {
    let pool = pool();
    let (_, first) = kept_stamped(&pool, ORDER[0], 5_000);
    // The same millisecond, and a clock that went back.
    let (_, second) = kept_stamped(&pool, ORDER[1], 5_000);
    let (_, third) = kept_stamped(&pool, ORDER[0], 10);
    assert!(first >= 5_000, "{first}");
    assert!(second > first, "{first} then {second}");
    assert!(third > second, "{second} then {third}");
}

#[test]
fn a_reading_stamped_after_a_record_carries_it() {
    let pool = pool();
    let (before, early) = kept_stamped(&pool, ORDER[0], 1_000);
    record(&pool, ORDER[0], Outcome::Failed(Failure::AtOnce), 1);
    let (after, late) = kept_stamped(&pool, ORDER[0], 1_000);
    assert_eq!(before, Health::default());
    assert_eq!(after, down(1, 1, 1 + MIN));
    assert!(late > early, "{early} then {late}");
}
