//! What a source keeps of its files that hold two episodes.

use super::*;
use crate::sources::{Audio, SourceId};

fn pool() -> SqlitePool {
    crate::cache::open_in_memory().expect("in-memory cache")
}

const SCOPE: ShowScope<'static> = ShowScope::new(SourceId::Megaplay, "7", Audio::Sub);

const ONE_TWO: Join = Join {
    first: 1,
    last: 2,
    secs: 2_868,
    split: 1_440,
};

#[test]
fn nothing_kept_is_no_join() {
    let pool = pool();
    assert!(kept(&pool, &SCOPE).is_empty());
    assert_eq!(covers(&pool, &SCOPE, 1), None);
}

#[test]
fn a_join_is_kept_for_its_source_show_and_audio_alone() {
    let pool = pool();
    record(&pool, &SCOPE, ONE_TWO);
    assert_eq!(kept(&pool, &SCOPE), vec![ONE_TWO]);
    assert_eq!(covers(&pool, &SCOPE, 1), Some(2));
    assert_eq!(covers(&pool, &SCOPE, 2), None, "named by its first episode");
    for other in [
        ShowScope::new(SourceId::Zokoanime, "7", Audio::Sub),
        ShowScope::new(SourceId::Megaplay, "8", Audio::Sub),
        ShowScope::new(SourceId::Megaplay, "7", Audio::Dub),
    ] {
        assert!(kept(&pool, &other).is_empty(), "{other:?}");
    }
}

#[test]
fn a_join_takes_the_place_of_one_it_overlaps_and_keeps_the_rest_in_order() {
    let pool = pool();
    let later = Join {
        first: 7,
        last: 8,
        ..ONE_TWO
    };
    record(&pool, &SCOPE, later);
    record(&pool, &SCOPE, ONE_TWO);
    let moved = Join {
        first: 2,
        last: 3,
        ..ONE_TWO
    };
    record(&pool, &SCOPE, moved);
    assert_eq!(kept(&pool, &SCOPE), vec![moved, later]);
}

#[test]
fn a_forgotten_join_is_gone_and_the_row_with_it() {
    let pool = pool();
    record(&pool, &SCOPE, ONE_TWO);
    forget(&pool, &SCOPE, 1);
    assert!(kept(&pool, &SCOPE).is_empty());
    let key = format!("{}{}", crate::cache::families::SOURCE_JOINED, SCOPE.named());
    assert_eq!(
        crate::cache::meta_cache_get(&pool, &key).ok().flatten(),
        None
    );
}

#[test]
fn a_row_that_cannot_be_read_is_no_join() {
    let pool = pool();
    let key = format!("{}{}", crate::cache::families::SOURCE_JOINED, SCOPE.named());
    crate::cache::meta_cache_put(&pool, &key, "not a list", 60).expect("written");
    assert!(kept(&pool, &SCOPE).is_empty());
}
