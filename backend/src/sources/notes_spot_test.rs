//! The notes a play leaves of a source's file: its length, its
//! subtitle languages, that it was the wrong one. Each is kept beside
//! the others, and beside "not there".

use super::*;
use crate::sources::facts::ShowScope;
use crate::sources::registry::ORDER;
use crate::sources::Audio;

const AT: u64 = 1_000_000;

fn pool() -> crate::cache::SqlitePool {
    crate::cache::open_in_memory().expect("in-memory cache")
}

fn spot() -> Spot {
    Spot {
        source: ORDER[0],
        kitsu_id: "7".into(),
        audio: Audio::Sub,
        at: "m12f1".into(),
        episode: 3,
    }
}

#[test]
fn nothing_noted_reads_as_nothing() {
    let notes = read(&pool(), &spot());
    assert_eq!(notes, Notes::default());
    assert!(!notes.bad(AT));
    assert_eq!(notes.subtitles(AT), None);
    assert_eq!(notes.length(), None);
}

#[test]
fn a_length_is_kept_to_the_whole_second() {
    let pool = pool();
    note_length(&pool, &spot(), 1_440.6);
    assert_eq!(read(&pool, &spot()).length_secs, Some(1_441));
    assert_eq!(read(&pool, &spot()).length(), Some(1_441.0));
}

#[test]
fn a_length_that_is_no_number_is_not_noted() {
    let pool = pool();
    for secs in [f64::NAN, f64::INFINITY, -3.0] {
        note_length(&pool, &spot(), secs);
        assert_eq!(read(&pool, &spot()).length_secs, None, "{secs}");
    }
}

#[test]
fn a_bad_file_is_kept_from_plays_for_thirty_days() {
    let pool = pool();
    note_bad(&pool, &spot(), AT);
    let notes = read(&pool, &spot());
    assert_eq!(notes.bad_at, Some(AT));
    assert!(notes.bad(AT));
    assert!(notes.bad(AT + BAD_SECS - 1));
    assert!(!notes.bad(AT + BAD_SECS), "judged afresh after thirty days");
    assert!(
        !notes.bad(AT - 1),
        "a clock set back does not keep it for good"
    );
}

#[test]
fn subtitle_languages_answer_for_a_week() {
    let pool = pool();
    note_subtitles(&pool, &spot(), vec!["en".into(), "pt-BR".into()], AT);
    let notes = read(&pool, &spot());
    assert_eq!(
        notes.subtitles(AT),
        Some(&["en".to_string(), "pt-BR".to_string()][..])
    );
    assert!(notes.subtitles(AT + SUBTITLES_SECS - 1).is_some());
    assert_eq!(notes.subtitles(AT + SUBTITLES_SECS), None);
    assert_eq!(notes.subtitles(AT - 1), None);
}

#[test]
fn each_kind_is_kept_beside_the_others() {
    let pool = pool();
    note_bad(&pool, &spot(), AT);
    note_length(&pool, &spot(), 1_400.0);
    note_subtitles(&pool, &spot(), vec!["en".into()], AT);
    note_not_there_spot(&pool, &spot(), AT + 5);
    let notes = read(&pool, &spot());
    assert_eq!(notes.length_secs, Some(1_400));
    assert_eq!(notes.bad_at, Some(AT));
    assert_eq!(notes.subtitles, Some((vec!["en".to_string()], AT)));
    assert_eq!(notes.not_there_at, Some(AT + 5));
}

#[test]
fn a_spot_is_the_row_a_source_numbering_from_a_place_keeps() {
    let pool = pool();
    let scope = ShowScope::new(ORDER[0], "7", Audio::Sub);
    note_not_there_at(&pool, &scope, "m12f1", 3, AT);
    assert_eq!(read(&pool, &spot()).not_there_at, Some(AT));
    note_length(&pool, &spot(), 60.0);
    assert_eq!(kept_at(&pool, &scope, "m12f1", 3).length_secs, Some(60));
}

#[test]
fn not_there_keeps_what_else_was_noted() {
    let pool = pool();
    let scope = ShowScope::new(ORDER[0], "7", Audio::Sub);
    note_bad(&pool, &spot(), AT);
    note_length(&pool, &spot(), 1_400.0);
    note_not_there_at(&pool, &scope, "m12f1", 3, AT + 1);
    let notes = read(&pool, &spot());
    assert_eq!(notes.length_secs, Some(1_400));
    assert_eq!(notes.bad_at, Some(AT));
}

#[test]
fn an_episode_seen_there_keeps_what_else_was_noted() {
    let pool = pool();
    let scope = ShowScope::new(ORDER[0], "7", Audio::Sub);
    note_length(&pool, &spot(), 1_400.0);
    note_not_there_at(&pool, &scope, "m12f1", 3, AT);
    note_there_at(&pool, &scope, "m12f1", 3);
    let notes = read(&pool, &spot());
    assert_eq!(notes.not_there_at, None);
    assert_eq!(notes.length_secs, Some(1_400));
}

#[test]
fn spots_apart_keep_apart() {
    let pool = pool();
    note_bad(&pool, &spot(), AT);
    for other in [
        Spot {
            source: ORDER[1],
            ..spot()
        },
        Spot {
            kitsu_id: "8".into(),
            ..spot()
        },
        Spot {
            audio: Audio::Dub,
            ..spot()
        },
        Spot {
            at: String::new(),
            ..spot()
        },
        Spot {
            episode: 4,
            ..spot()
        },
    ] {
        assert!(!read(&pool, &other).bad(AT), "{other:?}");
    }
}

#[test]
fn a_file_found_wrong_forgets_its_length_so_it_is_judged_afresh_by_a_new_one() {
    // Once the thirty days are up the file is judged as if never seen:
    // a site that replaced it is measured again, not read by the
    // length that condemned it.
    let pool = pool();
    note_length(&pool, &spot(), 2_880.0);
    note_bad(&pool, &spot(), AT);
    let notes = read(&pool, &spot());
    assert!(notes.bad(AT));
    assert_eq!(notes.length(), None);
}
