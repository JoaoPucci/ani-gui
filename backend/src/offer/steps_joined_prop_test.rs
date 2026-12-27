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

    /// After an episode finished, Continue goes where the steps go,
    /// whatever file a source keeps: the history records the last
    /// episode of the file watched. From an episode no kept file holds
    /// (an extra), the steps landing inside a file go past it, or, with
    /// nothing after it, back to the episode finished, as at a show's
    /// end. Otherwise it never lands inside a joined file, and opens
    /// part-way only at the start of a file's later episode.
    #[test]
    fn continue_lands_inside_no_file(asked in show_ask(), joins in joins()) {
        let answer = steps_across(&asked, &joins);
        let episode = answer.steps.resume.episode;
        let plain = steps(&asked.ask).resume.episode;
        let finished = !asked.ask.left_part_way
            && asked.ask.last_watched.is_some_and(|last| last != plain);
        if finished {
            let last = asked.ask.last_watched.unwrap_or_default();
            prop_assert_eq!(answer.resume_at, None);
            match super::super::joined::inside(&joins, plain) {
                Some(join) if super::super::joined::covering(&joins, last).is_none() => {
                    let past = f64::from(join.last) + 1.0;
                    let at_end = asked.ask.cap.is_some_and(|cap| past > f64::from(cap));
                    prop_assert_eq!(episode, if at_end { last } else { past });
                }
                _ => prop_assert_eq!(episode, plain),
            }
        } else {
            prop_assert!(super::super::joined::inside(&joins, episode).is_none());
            if let Some(at) = answer.resume_at {
                prop_assert!(joins.iter().any(|j| f64::from(j.first) == episode && j.split == at));
            }
        }
    }

    /// The steps either side never land inside a joined file the play
    /// said nothing against, and on never steps back. The file playing
    /// goes as far as its play said, over any other source's file that
    /// holds one of its episodes; a play that said nothing moves on as
    /// without joins, but from an extra no file holds, past a file it
    /// would land inside.
    #[test]
    fn the_steps_land_inside_no_file(asked in show_ask(), joins in joins()) {
        if let Some(around) = steps_across(&asked, &joins).steps.around {
            let playing = asked.ask.playing.unwrap_or_default();
            let covers = asked
                .covers
                .filter(|c| playing.fract() == 0.0 && playing >= 1.0 && f64::from(*c) >= playing);
            // The files the one playing does not hold an episode of.
            let others: Vec<Join> = joins
                .iter()
                .copied()
                .filter(|j| covers.is_none_or(|c| f64::from(j.last) < playing || c < j.first))
                .collect();
            prop_assert!(around.next.episode > playing);
            if let Some(c) = covers {
                prop_assert!(super::super::joined::inside(&others, around.next.episode).is_none());
                prop_assert!(around.next.episode > f64::from(c));
            } else {
                // A play that said nothing of its file steps on as
                // without joins, whatever file another source keeps,
                // when a kept file holds the episode playing: the file
                // playing may hold it alone. From an episode no kept
                // file holds (an extra), a step that would land inside
                // a file goes past it.
                let plain = steps(&asked.ask).around.expect("an episode plays");
                match super::super::joined::inside(&joins, plain.next.episode) {
                    Some(join) if super::super::joined::covering(&joins, playing).is_none() => {
                        prop_assert_eq!(around.next.episode, f64::from(join.last) + 1.0);
                    }
                    _ => prop_assert_eq!(around.next, plain.next),
                }
                prop_assert!(super::super::joined::inside(&joins, around.next.episode).is_none()
                    || super::super::joined::covering(&joins, playing).is_some());
                prop_assert!(super::super::joined::inside(&joins, around.previous.episode).is_none());
            }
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
        let closed = answer.steps.around.is_some_and(|a| a.next.open)
            && stopped.steps.around.is_some_and(|a| !a.next.open);
        prop_assert_eq!(stopped.recheck_in, closed.then_some(60));
        prop_assert_eq!(stopped.next_held, closed);
        if let (Some(was), Some(now)) = (answer.steps.around, stopped.steps.around) {
            prop_assert_eq!(was.previous, now.previous);
            prop_assert_eq!(was.next.episode, now.next.episode);
            prop_assert_eq!(now.next.open, was.next.open && was.next.episode != f64::from(hole));
        }
    }
}

proptest! {
    /// The kept files and holes are read for the show an ask names
    /// exactly when its page plays the numbered copy: no copy named, or
    /// the standard one; never for any other copy.
    #[test]
    fn the_kept_show_is_named_only_for_the_numbered_copy(
        kitsu in proptest::option::of("[0-9]{1,6}"),
        version in proptest::option::of(prop_oneof![
            Just("standard".to_string()),
            Just("uncensored".to_string()),
            ".{0,12}",
        ]),
    ) {
        let asked = ShowAsk {
            kitsu_id: kitsu.clone(),
            version: version.clone(),
            ..ShowAsk::default()
        };
        let numbered = matches!(version.as_deref(), None | Some("standard"));
        prop_assert_eq!(
            asked.kept_show(),
            if numbered { kitsu.as_deref() } else { None }
        );
    }
}

proptest! {
    /// An answer held until a lapse asks again at the sooner of the
    /// lapse and the moment it said, and changes nothing else.
    #[test]
    fn an_answer_is_held_until_the_sooner_of_its_lapses(
        asked in show_ask(),
        said in proptest::option::of(0u32..120),
        lapse in proptest::option::of(0u64..(u64::from(u32::MAX) + 10)),
    ) {
        let answer = ShowSteps { recheck_in: said, ..steps_across(&asked, &[]) };
        let held = super::read::held_until(answer, lapse);
        prop_assert_eq!(held.steps, answer.steps);
        prop_assert_eq!(held.resume_at, answer.resume_at);
        let lapse = lapse.map(|secs| u32::try_from(secs).unwrap_or(u32::MAX));
        let soonest = [said, lapse].into_iter().flatten().min();
        prop_assert_eq!(held.recheck_in, soonest);
    }
}
