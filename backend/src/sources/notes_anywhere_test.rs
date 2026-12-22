//! A hole read without the place a source numbers the show from.

use super::*;
use crate::sources::registry::ORDER;
use crate::sources::Audio;

const NOW: u64 = 2_000_000_000;
const SCOPE: ShowScope<'static> = ShowScope::new(ORDER[0], "1", Audio::Sub);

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
        &ShowScope::new(ORDER[0], "11", Audio::Sub),
        "m21",
        2,
        NOW,
    );
    note_not_there_at(
        &pool,
        &ShowScope::new(ORDER[0], "21", Audio::Sub),
        "m21",
        2,
        NOW,
    );
    note_not_there_at(
        &pool,
        &ShowScope::new(ORDER[0], "1", Audio::Dub),
        "m21",
        2,
        NOW,
    );
    note_not_there_at(
        &pool,
        &ShowScope::new(ORDER[1], "1", Audio::Sub),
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
            source: ORDER[0],
            kitsu_id: "1".into(),
            audio: Audio::Sub,
            at: String::new(),
            episode: 2,
        },
        1_440.0,
    );
    assert!(!not_there_anywhere(&pool, &SCOPE, 2, NOW));
}

#[test]
fn the_episodes_still_noted_not_there_up_to_a_reach_are_read_together() {
    let pool = pool();
    note_not_there_at(&pool, &SCOPE, "m21", 5, NOW);
    note_not_there_at(&pool, &SCOPE, "", 2, NOW);
    note_not_there_at(&pool, &SCOPE, "m21@3", 2, NOW);
    note_not_there_at(&pool, &SCOPE, "m21", 9, NOW);
    note_not_there_at(&pool, &SCOPE, "m21", 3, NOW - NOT_THERE_SECS);
    note_not_there_at(&pool, &SCOPE, "m21", 4, NOW);
    note_there_at(&pool, &SCOPE, "m21", 4);
    for other in [
        ShowScope::new(ORDER[0], "11", Audio::Sub),
        ShowScope::new(ORDER[0], "21", Audio::Sub),
        ShowScope::new(ORDER[0], "1", Audio::Dub),
        ShowScope::new(ORDER[1], "1", Audio::Sub),
    ] {
        note_not_there_at(&pool, &other, "m21", 6, NOW);
    }
    // In order, each once, none past the reach, none aged out, none
    // noted there since, and none of another show, audio or source.
    assert_eq!(not_there_upto(&pool, &SCOPE, 8, NOW), [2, 5]);
    assert_eq!(not_there_upto(&pool, &SCOPE, 9, NOW), [2, 5, 9]);
    assert_eq!(not_there_upto(&pool, &SCOPE, 0, NOW), [0_u32; 0]);
}
