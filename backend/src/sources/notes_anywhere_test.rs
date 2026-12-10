//! A hole read without the place a source numbers the show from.

use super::*;
use crate::sources::{Audio, SourceId};

const NOW: u64 = 2_000_000_000;
const SCOPE: ShowScope<'static> = ShowScope::new(SourceId::Megaplay, "1", Audio::Sub);

fn pool() -> SqlitePool {
    crate::cache::open_in_memory().expect("in-memory cache")
}

#[test]
fn a_not_there_noted_at_any_place_is_read() {
    let pool = pool();
    note_not_there_at(&pool, &SCOPE, "m21", 2, NOW);
    assert!(not_there_anywhere(&pool, &SCOPE, 2, NOW));
    assert!(not_there_anywhere(
        &pool,
        &SCOPE,
        2,
        NOW + NOT_THERE_SECS - 1
    ));
    assert!(
        !not_there_anywhere(&pool, &SCOPE, 2, NOW + NOT_THERE_SECS),
        "it ages out"
    );
}

#[test]
fn another_episode_show_audio_or_source_is_not_read() {
    let pool = pool();
    note_not_there_at(&pool, &SCOPE, "m21", 12, NOW);
    note_not_there_at(
        &pool,
        &ShowScope::new(SourceId::Megaplay, "11", Audio::Sub),
        "m21",
        2,
        NOW,
    );
    note_not_there_at(
        &pool,
        &ShowScope::new(SourceId::Megaplay, "21", Audio::Sub),
        "m21",
        2,
        NOW,
    );
    note_not_there_at(
        &pool,
        &ShowScope::new(SourceId::Megaplay, "1", Audio::Dub),
        "m21",
        2,
        NOW,
    );
    note_not_there_at(
        &pool,
        &ShowScope::new(SourceId::Zokoanime, "1", Audio::Sub),
        "m21",
        2,
        NOW,
    );
    assert!(!not_there_anywhere(&pool, &SCOPE, 2, NOW));
    assert!(not_there_anywhere(&pool, &SCOPE, 12, NOW));
}

#[test]
fn an_episode_noted_there_is_no_hole() {
    let pool = pool();
    note_not_there_at(&pool, &SCOPE, "m21", 2, NOW);
    note_there_at(&pool, &SCOPE, "m21", 2);
    note_length(
        &pool,
        &Spot {
            source: SourceId::Megaplay,
            kitsu_id: "1".into(),
            audio: Audio::Sub,
            at: String::new(),
            episode: 2,
        },
        1_440.0,
    );
    assert!(!not_there_anywhere(&pool, &SCOPE, 2, NOW));
}
