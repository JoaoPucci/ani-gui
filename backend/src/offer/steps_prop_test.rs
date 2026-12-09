//! Property coverage for where a viewer goes from where they stand.

use proptest::prelude::*;

use super::*;
use crate::offer::resume::{next_episode, previous_episode};

/// An episode as a page can name it: whole, or an extra a tenth to
/// nine tenths past a whole one.
fn episode() -> impl Strategy<Value = f64> {
    (0u32..400, 0u32..10)
        .prop_map(|(whole, tenths)| f64::from(whole) + f64::from(tenths) / 10.0)
        .prop_filter("an episode is past zero", |e| *e > 0.0)
}

/// Extras as the check lists them: fractional episodes, written.
fn extras() -> impl Strategy<Value = Vec<String>> {
    proptest::collection::vec(
        episode()
            .prop_filter("an extra", |e| e.fract() != 0.0)
            .prop_map(|e| e.to_string()),
        0..6,
    )
}

fn ask() -> impl Strategy<Value = Ask> {
    (
        proptest::option::of(0u32..400),
        extras(),
        proptest::option::of(episode()),
        any::<bool>(),
        proptest::option::of(episode()),
        proptest::option::of(0u32..400),
    )
        .prop_map(
            |(cap, extras, last_watched, left_part_way, playing, download_max)| Ask {
                cap,
                extras,
                last_watched,
                left_part_way,
                playing,
                download_max,
            },
        )
}

/// Tags a check may list that name no episode.
fn junk() -> impl Strategy<Value = Vec<String>> {
    proptest::collection::vec(
        prop_oneof![
            Just(String::new()),
            Just("0".to_owned()),
            Just("-1.5".to_owned()),
            Just("x".to_owned()),
            Just("NaN".to_owned()),
        ],
        1..4,
    )
}

proptest! {
    /// Each part of the answer reads only its own part of the ask:
    /// Continue does not move with the episode playing or the
    /// download's bound, the steps not with the history, and the
    /// range not with where the viewer stands.
    #[test]
    fn each_answer_reads_only_its_own_part_of_the_ask(a in ask(), b in ask()) {
        let mixed = Ask {
            playing: b.playing,
            download_max: b.download_max,
            ..a.clone()
        };
        prop_assert_eq!(steps(&mixed).resume, steps(&a).resume);
        let moved = Ask {
            last_watched: b.last_watched,
            left_part_way: b.left_part_way,
            download_max: b.download_max,
            ..a.clone()
        };
        prop_assert_eq!(steps(&moved).around, steps(&a).around);
        let elsewhere = Ask {
            download_max: a.download_max,
            ..b
        };
        prop_assert_eq!(steps(&elsewhere).download, steps(&a).download);
    }

    /// The steps are offered exactly when an episode plays, and each
    /// goes where the episode before or after it is.
    #[test]
    fn the_steps_go_to_the_episodes_either_side(a in ask()) {
        let answer = steps(&a);
        match (a.playing, answer.around) {
            (None, None) => {}
            (Some(playing), Some(around)) => {
                let extras = crate::offer::resume::extra_numbers(&a.extras);
                prop_assert_eq!(around.previous.episode, previous_episode(playing, &extras));
                prop_assert_eq!(around.next.episode, next_episode(playing, &extras));
                prop_assert_eq!(around.previous.open, around.previous.episode >= 1.0);
            }
            (playing, around) => prop_assert!(false, "{:?} playing, {:?} offered", playing, around),
        }
    }

    /// A step forward is open exactly when it stays within the cap or
    /// lands on an extra the check listed.
    #[test]
    fn a_step_forward_is_open_within_the_cap_or_onto_a_listed_extra(a in ask()) {
        if let Some(around) = steps(&a).around {
            let next = around.next.episode;
            let listed = crate::offer::resume::extra_numbers(&a.extras).contains(&next);
            let inside = a.cap.is_none_or(|cap| next <= f64::from(cap));
            prop_assert_eq!(around.next.open, inside || listed);
        }
    }

    /// Tags that name no episode change nothing.
    #[test]
    fn tags_that_name_no_episode_change_nothing(a in ask(), junk in junk()) {
        let mut padded = a.clone();
        padded.extras.extend(junk);
        prop_assert_eq!(steps(&padded), steps(&a));
    }

    /// A download always opens on a range from episode 1 that is
    /// never empty.
    #[test]
    fn a_download_opens_on_a_range_from_the_first_episode(a in ask()) {
        let range = steps(&a).download;
        prop_assert_eq!(range.from, 1);
        prop_assert!(range.to >= 1);
    }
}
