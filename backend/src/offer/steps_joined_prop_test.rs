//! Property coverage for the steps across joined files.

use proptest::prelude::*;

use super::*;

fn joins() -> impl Strategy<Value = Vec<Join>> {
    proptest::collection::vec(
        (1u32..40, 1u32..3, 0u32..3000).prop_map(|(first, more, split)| Join {
            first,
            last: first + more,
            secs: 0,
            split,
        }),
        0..5,
    )
    .prop_map(together)
}

fn episode() -> impl Strategy<Value = f64> {
    prop_oneof![
        (0u32..50).prop_map(f64::from),
        (1u32..50, 1u32..10).prop_map(|(e, t)| f64::from(e) + f64::from(t) / 10.0),
    ]
}

fn show_ask() -> impl Strategy<Value = ShowAsk> {
    (
        proptest::option::of(0u32..60),
        proptest::option::of(episode()),
        any::<bool>(),
        proptest::option::of(episode()),
        proptest::option::of(0u32..60),
    )
        .prop_map(
            |(cap, last_watched, left_part_way, playing, covers)| ShowAsk {
                ask: Ask {
                    cap,
                    last_watched,
                    left_part_way,
                    playing,
                    ..Ask::default()
                },
                covers,
                ..ShowAsk::default()
            },
        )
}

proptest! {
    /// With nothing joined and no file said to cover more, the answer
    /// is the steps' own.
    #[test]
    fn nothing_joined_is_the_steps_answer(asked in show_ask()) {
        let asked = ShowAsk { covers: None, ..asked };
        let answer = steps_across(&asked, &[]);
        prop_assert_eq!(answer.steps, steps(&asked.ask));
        prop_assert_eq!(answer.resume_at, None);
    }

    /// Continue never lands inside a joined file, and opens part-way
    /// only at the start of a file's later episode.
    #[test]
    fn continue_lands_inside_no_file(asked in show_ask(), joins in joins()) {
        let answer = steps_across(&asked, &joins);
        let episode = answer.steps.resume.episode;
        prop_assert!(super::super::joined::inside(&joins, episode).is_none());
        if let Some(at) = answer.resume_at {
            prop_assert!(joins.iter().any(|j| f64::from(j.first) == episode && j.split == at));
        }
    }

    /// The steps either side never land inside a joined file, and on
    /// never steps back.
    #[test]
    fn the_steps_land_inside_no_file(asked in show_ask(), joins in joins()) {
        let asked = ShowAsk { covers: None, ..asked };
        if let Some(around) = steps_across(&asked, &joins).steps.around {
            let playing = asked.ask.playing.unwrap_or_default();
            prop_assert!(super::super::joined::inside(&joins, around.next.episode).is_none());
            prop_assert!(super::super::joined::inside(&joins, around.previous.episode).is_none());
            prop_assert!(around.next.episode > playing);
        }
    }

    /// A download's range is never changed by a join.
    #[test]
    fn the_download_range_is_the_steps_range(asked in show_ask(), joins in joins()) {
        prop_assert_eq!(steps_across(&asked, &joins).steps.download, steps(&asked.ask).download);
    }
}

proptest! {
    /// A hole closes the step on and changes nothing else.
    #[test]
    fn a_hole_closes_the_step_on_alone(asked in show_ask(), joins in joins(), hole in 0u32..60) {
        let answer = steps_across(&asked, &joins);
        let stopped = stopped_at_hole(answer, |e| e == hole);
        prop_assert_eq!(stopped.steps.resume, answer.steps.resume);
        prop_assert_eq!(stopped.resume_at, answer.resume_at);
        prop_assert_eq!(stopped.steps.download, answer.steps.download);
        if let (Some(was), Some(now)) = (answer.steps.around, stopped.steps.around) {
            prop_assert_eq!(was.previous, now.previous);
            prop_assert_eq!(was.next.episode, now.next.episode);
            prop_assert_eq!(now.next.open, was.next.open && was.next.episode != f64::from(hole));
        }
    }
}
