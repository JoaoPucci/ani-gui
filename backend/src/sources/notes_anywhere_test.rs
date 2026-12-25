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

/// A note of the episode's hole, as of `at`, with nothing else noted.
fn hole_at(at: u64) -> Notes {
    Notes {
        not_there_at: Some(at),
        ..Notes::default()
    }
}

#[test]
fn a_hole_noted_or_dropped_moves_what_the_steps_read() {
    assert!(anywhere::steps_read_moved(&Notes::default(), &hole_at(NOW)));
    assert!(anywhere::steps_read_moved(&hole_at(NOW), &Notes::default()));
}

#[test]
fn a_hole_noted_again_while_it_still_answers_moves_nothing_the_steps_read() {
    // A walk that finds the episode still missing writes the note again
    // with the time it looked: the hole the steps route reads is the
    // same one, before and after.
    assert!(!anywhere::steps_read_moved(
        &hole_at(NOW),
        &hole_at(NOW + 60)
    ));
    assert!(!anywhere::steps_read_moved(
        &hole_at(NOW),
        &hole_at(NOW + NOT_THERE_SECS - 1)
    ));
}

#[test]
fn a_hole_noted_again_after_its_note_lapsed_moves_what_the_steps_read() {
    // The lapsed note read as no hole: the one written now is a hole
    // again.
    assert!(anywhere::steps_read_moved(
        &hole_at(NOW),
        &hole_at(NOW + NOT_THERE_SECS)
    ));
}

#[test]
fn a_length_measured_or_changed_moves_what_the_steps_read() {
    let measured = |secs| Notes {
        length_secs: secs,
        ..hole_at(NOW)
    };
    assert!(anywhere::steps_read_moved(
        &measured(None),
        &measured(Some(1_440))
    ));
    assert!(anywhere::steps_read_moved(
        &measured(Some(1_440)),
        &measured(Some(1_500))
    ));
}

#[test]
fn a_reading_notes_when_a_hole_lapses_and_when_its_row_does() {
    let pool = pool();
    let now = crate::sources::facts::now();
    note_not_there_at(&pool, &SCOPE, "m21", 2, now - 10);
    let reading = crate::cache::as_of::Reading::at(&pool, now);
    assert!(not_there_anywhere_in(&reading, &SCOPE, 2));
    let lapses = reading.lapses();
    let hole_ends = now - 10 + NOT_THERE_SECS;
    assert!(lapses.contains(&hole_ends), "{lapses:?}");
    assert_eq!(lapses.len(), 2, "the hole's hour and the row's end");
    assert!(!not_there_anywhere_in(&reading.later(hole_ends), &SCOPE, 2));
    assert_eq!(anywhere_in(&reading.later(hole_ends), &SCOPE, 2).len(), 1);
    let row_ends = *lapses.last().expect("the row's end");
    assert!(anywhere_in(&reading.later(row_ends), &SCOPE, 2).is_empty());
}
