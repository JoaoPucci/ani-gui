//! A source's length counts, as Diagnostics reads them.

use super::*;
use crate::sources::registry::ORDER;

fn pool() -> SqlitePool {
    crate::cache::open_in_memory().expect("in-memory cache")
}

#[test]
fn nothing_counted_is_all_zeros() {
    assert_eq!(kept(&pool(), ORDER[0]), LengthCounts::default());
}

#[test]
fn each_finding_is_counted_on_its_own_line() {
    let pool = pool();
    for found in [
        Length::Near,
        Length::Near,
        Length::FarConfirmed,
        Length::FarLost,
        Length::FarAlone,
        Length::NoKitsuLength,
        Length::NoKitsuLength,
        Length::NoKitsuLength,
    ] {
        count(&pool, ORDER[0], found);
    }
    assert_eq!(
        kept(&pool, ORDER[0]),
        LengthCounts {
            near: 2,
            far_confirmed: 1,
            far_lost: 1,
            far_alone: 1,
            no_kitsu_length: 3,
        }
    );
}

#[test]
fn each_source_counts_apart() {
    let pool = pool();
    count(&pool, ORDER[0], Length::Near);
    assert_eq!(kept(&pool, ORDER[1]), LengthCounts::default());
}

#[test]
fn the_counts_are_kept_under_their_family() {
    let pool = pool();
    count(&pool, ORDER[0], Length::FarAlone);
    let key = format!(
        "{}{}",
        crate::cache::families::SOURCE_COUNT,
        ORDER[0].label()
    );
    assert!(crate::cache::meta_cache_get(&pool, &key)
        .expect("a read")
        .is_some());
}

#[test]
fn a_row_that_cannot_be_read_is_all_zeros() {
    let pool = pool();
    let key = format!(
        "{}{}",
        crate::cache::families::SOURCE_COUNT,
        ORDER[0].label()
    );
    crate::cache::meta_cache_put(&pool, &key, "not json", 60).expect("a write");
    assert_eq!(kept(&pool, ORDER[0]), LengthCounts::default());
}
