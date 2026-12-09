//! Where a viewer goes from where they stand, held to the shared
//! vectors (`tests/fixtures/steps/vectors.json`): the renderer's own
//! cases from when it worked this out itself, with the answers its
//! rules gave. The renderer's fake of the route runs the same ones.

use serde::Deserialize;
use serde_json::Value;

use super::*;

const VECTORS: &str = include_str!("../../../tests/fixtures/steps/vectors.json");

#[derive(Deserialize)]
struct Vector {
    case: String,
    ask: Ask,
    steps: Value,
}

/// Whether `got` says what `want` says, numbers compared as numbers:
/// the vectors write a whole episode as `6`, the answer as `6.0`.
fn same(got: &Value, want: &Value) -> bool {
    match (got, want) {
        (Value::Number(a), Value::Number(b)) => a.as_f64() == b.as_f64(),
        (Value::Object(a), Value::Object(b)) => {
            a.len() == b.len()
                && a.iter()
                    .all(|(key, a)| b.get(key).is_some_and(|b| same(a, b)))
        }
        (Value::Array(a), Value::Array(b)) => {
            a.len() == b.len() && a.iter().zip(b).all(|(a, b)| same(a, b))
        }
        _ => got == want,
    }
}

fn vectors() -> Vec<Vector> {
    serde_json::from_str(VECTORS).expect("the vectors read")
}

#[test]
fn every_vector_is_answered_as_the_renderer_answered_it() {
    let vectors = vectors();
    assert!(vectors.len() >= 40, "the vectors are all there");
    for vector in vectors {
        let got = serde_json::to_value(steps(&vector.ask)).expect("an answer is written");
        assert!(
            same(&got, &vector.steps),
            "{}: answered {got}, the renderer answered {}",
            vector.case,
            vector.steps
        );
    }
}

#[test]
fn an_ask_that_says_nothing_is_a_viewer_with_no_history_on_a_page_that_plays_nothing() {
    let ask: Ask = serde_json::from_str("{}").expect("an empty ask reads");
    assert_eq!(ask, Ask::default());
    assert_eq!(
        steps(&ask),
        Steps {
            resume: Resume { episode: 1.0 },
            around: None,
            download: Span { from: 1, to: 10 },
        }
    );
}

#[test]
fn continue_goes_on_to_the_next_episode_and_back_to_one_left_part_way() {
    let at = |last, left_part_way| {
        steps(&Ask {
            cap: Some(12),
            last_watched: Some(last),
            left_part_way,
            ..Ask::default()
        })
        .resume
        .episode
    };
    assert_eq!(at(5.0, false), 6.0);
    assert_eq!(at(5.0, true), 5.0);
    assert_eq!(at(12.0, false), 12.0);
}

#[test]
fn the_player_is_told_both_steps_and_which_it_may_take() {
    let around = steps(&Ask {
        cap: Some(12),
        playing: Some(12.0),
        ..Ask::default()
    })
    .around;
    assert_eq!(
        around,
        Some(Around {
            previous: Step {
                episode: 11.0,
                open: true
            },
            next: Step {
                episode: 13.0,
                open: false
            },
        })
    );
}

#[test]
fn a_download_opens_on_as_far_as_the_page_says_it_may_go() {
    let range = |download_max| {
        steps(&Ask {
            download_max,
            ..Ask::default()
        })
        .download
    };
    assert_eq!(range(Some(13)), Span { from: 1, to: 13 });
    assert_eq!(range(None), Span { from: 1, to: 10 });
}

#[test]
fn a_whole_episode_is_written_as_a_number_the_renderer_reads() {
    let written = serde_json::to_value(steps(&Ask {
        last_watched: Some(5.0),
        ..Ask::default()
    }))
    .expect("an answer is written");
    assert_eq!(written["resume"]["episode"].as_f64(), Some(6.0));
    assert!(written.get("around").is_none(), "no episode plays");
}
