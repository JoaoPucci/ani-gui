use std::collections::BTreeSet;

use proptest::prelude::*;

use super::*;
use crate::cache::{meta_cache_delete, meta_cache_put, open_in_memory};

/// A key the cache's families know.
fn key(id: &str) -> String {
    format!("{}{id}", crate::cache::families::AIRING)
}

/// When the row under `key` was written.
fn written(pool: &SqlitePool, key: &str) -> u64 {
    meta_cache_row(pool, key)
        .expect("the cache")
        .expect("a row")
        .fetched_at
}

#[test]
fn a_row_is_read_until_its_lifetime_ends_and_its_end_is_noted() {
    let pool = open_in_memory().expect("pool");
    meta_cache_put(&pool, &key("1"), "one", 60).expect("kept");
    let at = written(&pool, &key("1"));
    let now = Reading::at(&pool, at);
    assert_eq!(now.moment(), at);
    assert_eq!(now.get(&key("1")).as_deref(), Some("one"));
    assert_eq!(now.get(&key("2")), None);
    assert_eq!(now.lapses(), BTreeSet::from([at + 60]));
    assert_eq!(now.later(at + 59).get(&key("1")).as_deref(), Some("one"));
    let then = now.later(at + 60);
    assert_eq!(then.get(&key("1")), None);
    assert!(then.lapses().is_empty());
}

#[test]
fn a_later_reading_reads_the_rows_as_first_read() {
    // What lapsing alone does is asked: a row gone since the first
    // read is still read, as it was, until its end.
    let pool = open_in_memory().expect("pool");
    meta_cache_put(&pool, &key("1"), "one", 60).expect("kept");
    let now = Reading::now(&pool);
    assert!(now.get(&key("1")).is_some());
    assert_eq!(now.under(&key(""), |_| true).len(), 1);
    meta_cache_delete(&pool, &key("1")).expect("deleted");
    let later = now.later(now.moment() + 1);
    assert_eq!(later.get(&key("1")).as_deref(), Some("one"));
    assert_eq!(later.under(&key(""), |_| true).len(), 1);
}

#[test]
fn rows_under_a_prefix_are_read_at_the_moment_and_note_nothing() {
    let pool = open_in_memory().expect("pool");
    meta_cache_put(&pool, &key("1"), "one", 60).expect("kept");
    meta_cache_put(&pool, &key("2"), "two", 120).expect("kept");
    meta_cache_put(&pool, &key("3"), "lapsed", 0).expect("kept");
    // Each row's own write: a second may pass between them.
    let (one, two) = (written(&pool, &key("1")), written(&pool, &key("2")));
    let at = written(&pool, &key("3"));
    let now = Reading::at(&pool, at);
    let mut under = now.under(&key(""), |_| true);
    under.sort_by(|a, b| a.key.cmp(&b.key));
    let read: Vec<_> = under.iter().map(|k| (k.body.as_str(), k.ends)).collect();
    assert_eq!(read, [("one", one + 60), ("two", two + 120)]);
    assert!(now.lapses().is_empty());
    let kept: Vec<_> = now.under(&key(""), |key| key.ends_with('2'));
    assert_eq!(kept.len(), 1);
    assert_eq!(kept[0].body, "two");
    let later: Vec<_> = now
        .later(one + 60)
        .under(&key(""), |_| true)
        .into_iter()
        .map(|k| k.body)
        .collect();
    assert_eq!(later, ["two"]);
}

#[test]
fn only_a_moment_still_to_come_is_noted() {
    let pool = open_in_memory().expect("pool");
    let now = Reading::at(&pool, 100);
    now.rests_on(99);
    now.rests_on(100);
    now.rests_on(160);
    assert_eq!(now.lapses(), BTreeSet::from([160]));
}

#[test]
fn the_first_change_is_the_first_lapse_that_changes_the_answer() {
    let pool = open_in_memory().expect("pool");
    meta_cache_put(&pool, &key("1"), "one", 60).expect("kept");
    meta_cache_put(&pool, &key("2"), "two", 120).expect("kept");
    let at = written(&pool, &key("1"));
    let two = written(&pool, &key("2"));
    let now = Reading::at(&pool, at);
    // Reads both rows, and answers by the second alone.
    let read = |reading: &Reading<'_>| {
        let _ = reading.get(&key("1"));
        reading.get(&key("2"))
    };
    let answer = read(&now);
    assert_eq!(first_change(&now, &answer, read), Some(two + 120));
    // An answer neither lapse changes.
    let nothing = |reading: &Reading<'_>| {
        let _ = reading.get(&key("1"));
        true
    };
    assert_eq!(first_change(&now, &nothing(&now), nothing), None);
}

proptest! {
    /// Whatever moments the tries reveal, all at once or one after the
    /// other, the answer is the first moment the answer differs at.
    #[test]
    fn first_differing_is_the_first_moment_the_answer_differs(
        points in proptest::collection::btree_set(1u64..1_000, 0..20),
        values in proptest::collection::vec(0u8..3, 21),
        all_at_once in any::<bool>(),
    ) {
        let points: Vec<u64> = points.into_iter().collect();
        let value = |t: u64| values[points.iter().filter(|p| **p <= t).count()];
        let start = value(0);
        let expected = points.iter().copied().find(|p| value(*p) != start);
        let after = |t: u64| points.iter().copied().find(|p| *p > t);
        let first: BTreeSet<u64> = if all_at_once {
            points.iter().copied().collect()
        } else {
            after(0).into_iter().collect()
        };
        let got = first_differing(first, |at| {
            let more = if all_at_once { BTreeSet::new() } else { after(at).into_iter().collect() };
            (value(at) == start, more)
        });
        prop_assert_eq!(got, expected);
    }
}
