//! The notes a source keeps per episode, and what "not there" answers.

use super::*;
use crate::sources::facts::ShowScope;
use crate::sources::registry::ORDER;
use crate::sources::Audio;

const AT: u64 = 1_000_000;

fn pool() -> crate::cache::SqlitePool {
    crate::cache::open_in_memory().expect("in-memory cache")
}

fn scope() -> ShowScope<'static> {
    ShowScope::new(ORDER[0], "7", Audio::Sub)
}

#[test]
fn an_episode_nothing_was_noted_of_has_no_notes() {
    let pool = pool();
    assert_eq!(kept(&pool, &scope(), 3), Notes::default());
    assert!(!kept(&pool, &scope(), 3).not_there(AT));
}

#[test]
fn a_not_there_note_answers_for_an_hour() {
    let pool = pool();
    note_not_there(&pool, &scope(), 3, AT);
    let notes = kept(&pool, &scope(), 3);
    assert_eq!(notes.not_there_at, Some(AT));
    assert!(notes.not_there(AT));
    assert!(notes.not_there(AT + 3_599));
    assert!(!notes.not_there(AT + 3_600), "an hour on");
    // A clock set back does not make it new for good.
    assert!(!notes.not_there(AT - 1));
}

#[test]
fn each_source_show_audio_and_episode_has_notes_of_its_own() {
    let pool = pool();
    note_not_there(&pool, &scope(), 3, AT);
    for (scope, episode) in [
        (ShowScope::new(ORDER[1], "7", Audio::Sub), 3),
        (ShowScope::new(ORDER[0], "8", Audio::Sub), 3),
        (ShowScope::new(ORDER[0], "7", Audio::Dub), 3),
        (scope(), 4),
    ] {
        assert_eq!(
            kept(&pool, &scope, episode),
            Notes::default(),
            "{scope:?} {episode}"
        );
    }
}

#[test]
fn an_episode_seen_there_loses_its_not_there_note() {
    let pool = pool();
    note_not_there(&pool, &scope(), 3, AT);
    note_there(&pool, &scope(), 3);
    assert!(!kept(&pool, &scope(), 3).not_there(AT));
}

#[test]
fn an_episode_seen_there_with_nothing_noted_writes_nothing() {
    let pool = pool();
    let written = std::rc::Rc::new(std::cell::Cell::new(0));
    let count = written.clone();
    let _observing = crate::cache::put_observer::observe_puts(move |_| count.set(count.get() + 1));
    note_there(&pool, &scope(), 3);
    assert_eq!(written.get(), 0);
}

#[test]
fn a_note_survives_a_restart() {
    let dir = tempfile::TempDir::new().expect("scratch");
    let path = dir.path().join("cache.db");
    {
        let pool = crate::cache::open_pool(&path).expect("cache");
        note_not_there(&pool, &scope(), 3, AT);
    }
    let (pool, _) = crate::cache::open_pool_reclaiming(&path).expect("cache again");
    assert_eq!(kept(&pool, &scope(), 3).not_there_at, Some(AT));
}

#[test]
fn a_note_that_cannot_be_read_is_no_note() {
    let pool = pool();
    note_not_there(&pool, &scope(), 3, AT);
    let (key, _) = crate::cache::meta_cache_entries_prefix(&pool, "")
        .expect("rows")
        .remove(0);
    crate::cache::meta_cache_put(&pool, &key, "not notes", 3_600).expect("spoil");
    assert_eq!(kept(&pool, &scope(), 3), Notes::default());
}

proptest::proptest! {
    #[test]
    fn two_episodes_at_two_places_are_noted_apart(
        a in (1u32..=100_000, 1u32..=5_000, 1u32..=5_000),
        b in (1u32..=100_000, 1u32..=5_000, 1u32..=5_000),
    ) {
        use crate::sources::by_number::kept::Place;
        let scope = scope();
        let key_of = |(entry, first, episode): (u32, u32, u32)| {
            key(&scope, &Place { entry, first }.named(), episode)
        };
        proptest::prop_assert_eq!(key_of(a) == key_of(b), a == b);
    }
}
