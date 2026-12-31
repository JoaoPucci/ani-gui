//! The length check (section 4.5) held to a written decision, over
//! every combination of what the first source's file, the next
//! source's and the last source's measure, with Kitsu's length of the
//! episode at hand or not: which file plays, whether it is played as
//! holding its episode alone, whether the first file is noted as the
//! wrong one, and what the first source's tally of length checks
//! counts (so a confirmed far file is told from one nobody settled).
//!
//! The decision is written from the section's steps, not from the
//! walk: a first file near Kitsu's length plays; a far or unmeasured
//! one is set beside each next source's file in turn, where the same
//! length confirms it, a file near Kitsu's replaces it (the first is
//! noted wrong only when it was measured), and anything else says
//! nothing and the next is asked; when nobody settles it, the first
//! plays.
//!
//! The walk runs only in the video sources' mode; with the switch off
//! no play reaches it.

use std::sync::{Arc, Mutex};

use super::fake::{ask, log, pool, serve, show, Answer, Fake, Log, PLAY};
use super::*;
use crate::sources::notes;
use crate::sources::registry::ORDER;

/// Kitsu's length of every episode, in minutes.
const KITSU_MINUTES: f64 = 24.0;
/// A file near it.
const NEAR: f64 = 24.6 * 60.0;
/// Another file near it, not the first's length.
const NEAR_TOO: f64 = 23.2 * 60.0;
/// A file far from it.
const FAR: f64 = 85.0 * 60.0;
/// A file far from it and the same length as [`FAR`].
const FAR_SAME: f64 = FAR + 30.0;
/// A file far from it and not the same length as [`FAR`].
const FAR_OTHER: f64 = 60.0 * 60.0;

/// What the first source's file measures.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum First {
    Near,
    Far,
    Unmeasured,
}

/// What a later source answers.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Later {
    /// It has no file for the episode.
    Absent,
    /// A file near Kitsu's length.
    Near,
    /// A far file as long as the first's far one.
    FarSame,
    /// A far file of another length.
    FarOther,
    /// A file that could not be measured.
    Unmeasured,
}

const FIRSTS: [First; 3] = [First::Near, First::Far, First::Unmeasured];
const LATERS: [Later; 5] = [
    Later::Absent,
    Later::Near,
    Later::FarSame,
    Later::FarOther,
    Later::Unmeasured,
];

fn first_answer(first: First) -> Answer {
    serve(match first {
        First::Near => Some(NEAR),
        First::Far => Some(FAR),
        First::Unmeasured => None,
    })
}

fn later_answer(later: Later) -> Answer {
    match later {
        Later::Absent => Answer::Fail(SourceError::NoSuchEpisode),
        Later::Near => serve(Some(NEAR_TOO)),
        Later::FarSame => serve(Some(FAR_SAME)),
        Later::FarOther => serve(Some(FAR_OTHER)),
        Later::Unmeasured => serve(None),
    }
}

/// What a play of the case comes to.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct Outcome {
    /// The source whose file plays.
    played: SourceId,
    /// Whether it plays as holding its episode alone.
    alone: bool,
    /// Whether the first source's file is noted as the wrong one.
    first_bad: bool,
    /// What the first source's tally of length checks counted.
    counted: Option<Tally>,
}

/// The one length check a play counts for the first source, if any.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Tally {
    NoKitsuLength,
    Near,
    FarConfirmed,
    FarLost,
    FarAlone,
}

fn tally_of(counts: &crate::sources::counts::LengthCounts) -> Option<Tally> {
    let all = [
        (counts.no_kitsu_length, Tally::NoKitsuLength),
        (counts.near, Tally::Near),
        (counts.far_confirmed, Tally::FarConfirmed),
        (counts.far_lost, Tally::FarLost),
        (counts.far_alone, Tally::FarAlone),
    ];
    let counted: Vec<_> = all.iter().filter(|(n, _)| *n > 0).collect();
    assert!(
        counted.iter().all(|(n, _)| *n == 1) && counted.len() <= 1,
        "one check counted at most: {counts:?}"
    );
    counted.first().map(|(_, tally)| *tally)
}

/// The written decision.
fn decided(first: First, next: Later, last: Later, kitsu: bool) -> Outcome {
    let measured = first == First::Far;
    let first_plays = Outcome {
        played: ORDER[0],
        alone: false,
        first_bad: false,
        counted: None,
    };
    if !kitsu {
        return Outcome {
            counted: Some(Tally::NoKitsuLength),
            ..first_plays
        };
    }
    if first == First::Near {
        return Outcome {
            alone: true,
            counted: Some(Tally::Near),
            ..first_plays
        };
    }
    for (i, later) in [(1, next), (2, last)] {
        match later {
            Later::FarSame if measured => {
                return Outcome {
                    counted: Some(Tally::FarConfirmed),
                    ..first_plays
                }
            }
            Later::Near => {
                return Outcome {
                    played: ORDER[i],
                    alone: true,
                    first_bad: measured,
                    counted: measured.then_some(Tally::FarLost),
                }
            }
            _ => {}
        }
    }
    Outcome {
        counted: measured.then_some(Tally::FarAlone),
        ..first_plays
    }
}

fn seats(log: &Arc<Mutex<Log>>, answers: [Answer; 3]) -> Vec<Seat> {
    ORDER
        .iter()
        .zip(answers)
        .map(|(id, answer)| Fake::new(*id, answer, log).seat())
        .collect()
}

fn first_spot() -> notes::Spot {
    notes::Spot {
        source: ORDER[0],
        kitsu_id: "7".into(),
        audio: crate::sources::Audio::Sub,
        at: String::new(),
        episode: 1,
    }
}

async fn played(first: First, next: Later, last: Later, kitsu: bool) -> Outcome {
    let (pool, log) = (pool(), log());
    let seats = seats(
        &log,
        [first_answer(first), later_answer(next), later_answer(last)],
    );
    let show = if kitsu {
        show()
    } else {
        ShowQuery {
            episodes: Vec::new(),
            ..show()
        }
    };
    let ask = ask("1");
    let asked = Asked {
        show: &show,
        ask: &ask,
        cx: PLAY,
        copies: Copies::FallBack,
    };
    let played = run(&pool, &seats, &asked, &mut |_| {})
        .await
        .expect("the first source serves");
    Outcome {
        played: played.source,
        alone: played.alone,
        first_bad: notes::read(&pool, &first_spot()).bad(crate::sources::facts::now()),
        counted: tally_of(&crate::sources::counts::kept(&pool, ORDER[0])),
    }
}

#[test]
fn the_lengths_are_where_the_decision_says() {
    use crate::offer::length_check::{far, same};
    #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
    let kitsu = KITSU_MINUTES as u32;
    assert!(!far(NEAR, kitsu) && !far(NEAR_TOO, kitsu));
    assert!(far(FAR, kitsu) && far(FAR_SAME, kitsu) && far(FAR_OTHER, kitsu));
    assert!(same(FAR, FAR_SAME) && !same(FAR, FAR_OTHER));
    assert!(!same(FAR, NEAR_TOO) && !same(FAR_SAME, FAR_OTHER));
    assert!(show()
        .episodes
        .iter()
        .all(|e| e.length_minutes.map(std::num::NonZeroU32::get) == Some(kitsu)));
}

#[tokio::test]
async fn every_first_next_and_last_file_with_kitsus_length_or_without_plays_as_decided() {
    let mut differing = Vec::new();
    let mut cases = 0;
    for kitsu in [true, false] {
        for first in FIRSTS {
            for next in LATERS {
                for last in LATERS {
                    let got = played(first, next, last, kitsu).await;
                    let want = decided(first, next, last, kitsu);
                    cases += 1;
                    if got != want {
                        differing.push(format!(
                            "kitsu {kitsu}, first {first:?}, next {next:?}, last {last:?}: \
                             played {got:?}, decided {want:?}"
                        ));
                    }
                }
            }
        }
    }
    assert_eq!(cases, 2 * FIRSTS.len() * LATERS.len() * LATERS.len());
    assert!(
        differing.is_empty(),
        "{} of {cases} cases differ from the decision:\n{}",
        differing.len(),
        differing.join("\n")
    );
}
