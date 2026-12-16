//! Property coverage for files that hold two episodes.

use proptest::prelude::*;

use super::*;

fn evidence() -> impl Strategy<Value = Evidence> {
    (
        any::<bool>(),
        0u32..400_000,
        proptest::option::of(1u32..200),
        proptest::option::of(1u32..200),
        any::<bool>(),
    )
        .prop_map(|(confirmed_long, tenths, first, second, absent)| Evidence {
            confirmed_long,
            file_secs: f64::from(tenths) / 10.0,
            first_minutes: first,
            second_minutes: second,
            second_absent: absent,
        })
}

fn joins() -> impl Strategy<Value = Vec<Join>> {
    proptest::collection::vec(
        (0u32..60, 0u32..4, 0u32..5000, 0u32..3000).prop_map(|(first, more, secs, split)| Join {
            first,
            last: first + more,
            secs,
            split,
        }),
        0..8,
    )
}

proptest! {
    /// A file is joined only on all three pieces of evidence, with
    /// Kitsu's length of both episodes.
    #[test]
    fn joined_needs_every_piece(e in evidence()) {
        if joined(&e) {
            prop_assert!(e.confirmed_long && e.second_absent);
            let (first, second) = (e.first_minutes.unwrap(), e.second_minutes.unwrap());
            prop_assert!(holds_both(e.file_secs, first, second));
        }
    }

    /// With all three present, the length alone decides.
    #[test]
    fn with_the_rest_present_the_length_decides(e in evidence(), a in 1u32..200, b in 1u32..200) {
        let e = Evidence { confirmed_long: true, second_absent: true, first_minutes: Some(a), second_minutes: Some(b), ..e };
        prop_assert_eq!(joined(&e), holds_both(e.file_secs, a, b));
    }

    /// Which of the two episodes is named first does not matter.
    #[test]
    fn both_episodes_count_alike(tenths in 0u32..400_000, a in 1u32..200, b in 1u32..200) {
        let secs = f64::from(tenths) / 10.0;
        prop_assert_eq!(holds_both(secs, a, b), holds_both(secs, b, a));
    }

    /// Read together, the joins hold each episode in at most one file,
    /// each file holding more than one, in order, all of them given.
    #[test]
    fn together_keeps_files_apart_and_in_order(given in joins()) {
        let kept = together(given.clone());
        for pair in kept.windows(2) {
            prop_assert!(pair[0].last < pair[1].first);
        }
        for join in &kept {
            prop_assert!(join.first >= 1 && join.last > join.first);
            prop_assert!(given.contains(join));
        }
    }

    /// No step on from an episode lands inside a file, and back from an
    /// episode never lands inside one either.
    #[test]
    fn steps_never_land_inside_a_file(given in joins(), playing in 1u32..70) {
        let kept = together(given);
        let p = f64::from(playing);
        let next = next_past(&kept, p, p + 1.0);
        prop_assert!(inside(&kept, next).is_none());
        prop_assert!(next > p);
        let previous = previous_onto(&kept, p - 1.0);
        prop_assert!(inside(&kept, previous).is_none());
        prop_assert!(previous < p);
    }

    /// On from an episode no kept file holds (an extra, or one outside
    /// every file) never lands inside a file: the step without joins, or
    /// the episode after the file it would land inside. From one a kept
    /// file holds, only the file playing is stepped past.
    #[test]
    fn on_from_outside_every_file_lands_inside_none(
        given in joins(),
        whole in 0u32..70,
        tenths in 0u32..10,
        playing_file in any::<bool>(),
    ) {
        let kept = together(given);
        let p = f64::from(whole) + f64::from(tenths) / 10.0;
        let plain = if tenths == 0 { p + 1.0 } else { p.ceil() };
        let on: Vec<Join> = if playing_file {
            covering(&kept, p).copied().into_iter().collect()
        } else {
            Vec::new()
        };
        let next = next_across(&on, &kept, p, plain);
        prop_assert!(next > p);
        if covering(&kept, p).is_some() {
            prop_assert_eq!(next, next_past(&on, p, plain));
        } else {
            prop_assert!(inside(&kept, next).is_none());
            match inside(&kept, plain) {
                Some(join) => prop_assert_eq!(next, f64::from(join.last) + 1.0),
                None => prop_assert_eq!(next, plain),
            }
        }
    }

    /// A place opens inside no file: at a file's first episode, where
    /// its episode begins, when it was inside one, and as it was
    /// otherwise.
    #[test]
    fn a_place_opens_at_a_files_start(given in joins(), episode in 1u32..70) {
        let kept = together(given);
        let e = f64::from(episode);
        let (opened, at) = opened_at(&kept, e);
        prop_assert!(inside(&kept, opened).is_none());
        prop_assert_eq!(at.is_some(), inside(&kept, e).is_some());
        if at.is_none() {
            prop_assert_eq!(opened, e);
        }
    }

    /// The files a step reads are the files given, in their order, less
    /// some: none of them holds an episode held alone past its first,
    /// and every file left out holds one.
    #[test]
    fn a_file_stands_exactly_when_none_of_its_later_episodes_is_held_alone(
        all in joins(),
        alone in proptest::collection::vec(0u32..70, 0..6),
    ) {
        let stood = standing(&all, &alone);
        // A subsequence of the files given.
        let mut rest = all.iter();
        for join in &stood {
            prop_assert!(rest.any(|other| other == join), "{:?} out of order", join);
        }
        // No file kept holds an episode held alone past its first.
        for n in &alone {
            for join in &stood {
                prop_assert!(!(join.first < *n && *n <= join.last), "{} inside {:?}", n, join);
            }
        }
        // A file left out holds an episode held alone past its first.
        for join in all.iter().filter(|join| !stood.contains(join)) {
            let held = (join.first + 1..=join.last).any(|n| alone.contains(&n));
            prop_assert!(held, "{:?} left out", join);
        }
    }
}
