//! What a source keeps of its files that hold two episodes.

use super::*;
use crate::sources::registry::ORDER;
use crate::sources::Audio;

fn pool() -> SqlitePool {
    crate::cache::open_in_memory().expect("in-memory cache")
}

const SCOPE: ShowScope<'static> = ShowScope::new(ORDER[0], "7", Audio::Sub);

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
        ShowScope::new(ORDER[1], "7", Audio::Sub),
        ShowScope::new(ORDER[0], "8", Audio::Sub),
        ShowScope::new(ORDER[0], "7", Audio::Dub),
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

#[test]
fn a_file_found_holding_its_episode_alone_is_kept_for_that_file_and_scope() {
    let pool = pool();
    assert!(!held_alone(&pool, &SCOPE, 1));
    note_alone(&pool, &SCOPE, 1);
    note_alone(&pool, &SCOPE, 5);
    assert!(held_alone(&pool, &SCOPE, 1));
    assert!(held_alone(&pool, &SCOPE, 5));
    assert!(!held_alone(&pool, &SCOPE, 2));
    let other = ShowScope::new(ORDER[1], "7", Audio::Sub);
    assert!(!held_alone(&pool, &other, 1));
    assert!(kept(&pool, &SCOPE).is_empty(), "no join is made of it");
}

#[test]
fn a_play_says_how_far_its_file_goes_when_a_join_or_its_episode_alone_says() {
    let pool = pool();
    // Nothing kept and nothing found: the play cannot say.
    assert_eq!(reaches(&pool, &SCOPE, 1, false), None);
    // Found near Kitsu's length: the file holds its episode alone.
    assert_eq!(reaches(&pool, &SCOPE, 1, true), Some(1));
    // Its source has the next episode beside it.
    note_alone(&pool, &SCOPE, 3);
    assert_eq!(reaches(&pool, &SCOPE, 3, false), Some(3));
    // A join kept for the file.
    record(&pool, &SCOPE, ONE_TWO);
    assert_eq!(reaches(&pool, &SCOPE, 1, false), Some(2));
    assert_eq!(reaches(&pool, &SCOPE, 2, false), None);
}

#[test]
fn a_join_found_later_for_a_file_kept_alone_takes_its_place() {
    let pool = pool();
    note_alone(&pool, &SCOPE, 1);
    record(&pool, &SCOPE, ONE_TWO);
    assert!(!held_alone(&pool, &SCOPE, 1));
    assert_eq!(kept(&pool, &SCOPE), vec![ONE_TWO]);
}
