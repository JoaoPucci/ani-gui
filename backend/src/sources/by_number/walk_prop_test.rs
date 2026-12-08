//! The walk over every shape of answers.

use super::tests::{rechecked, walked};
use super::*;
use proptest::prelude::*;

fn cap() -> impl Strategy<Value = Option<u32>> {
    proptest::option::of(0u32..5_000)
}

proptest! {
    /// Against a source that carries an audio as a run from episode 1,
    /// the walk reaches exactly the run's end, or the ceiling, from
    /// whatever was held, inside its allowance.
    #[test]
    fn the_walk_reaches_the_end_of_a_run_from_1(
        cap in cap(),
        end in 0u32..5_000,
        held in 0u32..5_000,
    ) {
        let reach = cap.map_or(end, |cap| end.min(cap));
        let held = held.min(end);
        let (through, asked, ended) = walked(held, cap, |e| e <= end);
        prop_assert!(ended, "{:?}", asked);
        prop_assert_eq!(through, reach.max(held.min(cap.unwrap_or(u32::MAX))));
        prop_assert!(asked.len() <= MAX_ASKS as usize);
    }

    /// Single missing episodes inside the run do not end it: the walk
    /// reaches the run's end, or the ceiling, unless the ceiling is
    /// itself a missing one, which reads as the episode before it. A
    /// hole met while halving costs a second halving above it, so a
    /// long run with holes can spend the whole allowance first, with or
    /// without a ceiling: the walk then stops short of saying the run
    /// ended, having reached no further than the run does.
    #[test]
    fn single_holes_do_not_end_the_run(
        cap in cap(),
        end in 3u32..2_000,
        holes in proptest::collection::btree_set(2u32..2_000, 0..3),
    ) {
        // No two holes in a row, none at the run's end.
        let holes: Vec<u32> = holes
            .into_iter()
            .filter(|h| *h < end)
            .fold(Vec::new(), |mut kept, h| {
                if kept.last().is_none_or(|last: &u32| h > last + 1) {
                    kept.push(h);
                }
                kept
            });
        let has = |e: u32| e >= 1 && e <= end && !holes.contains(&e);
        let (through, asked, ended) = walked(0, cap, has);
        let reach = cap.map_or(end, |cap| end.min(cap));
        let want = match cap {
            Some(cap) if cap >= 1 && cap <= end && holes.contains(&cap) => cap - 1,
            _ => reach,
        };
        // What the walk can cost here: going up (or the ceiling's
        // three asks), a halving per stretch between holes, a look past
        // each hole, and the two that confirm the end. Where that fits
        // the allowance, the walk ends.
        let bits = 32 - cap.unwrap_or(end).max(end).leading_zeros();
        let stretches = u32::try_from(holes.len()).expect("few holes") + 1;
        let cost = (bits + 3) + stretches * (bits + 1) + 2;
        if cost <= MAX_ASKS {
            prop_assert!(ended, "cost {} {:?} {:?}", cost, holes, asked);
        }
        if ended {
            prop_assert_eq!(through, want, "{:?} {:?}", holes, asked);
        } else {
            prop_assert_eq!(asked.len(), MAX_ASKS as usize, "{:?}", asked);
            prop_assert!(!holes.is_empty(), "{:?} {:?}", holes, asked);
            prop_assert!(through <= want, "{:?} {:?}", holes, asked);
        }
    }

    /// Whatever the source answers, the walk stops inside its
    /// allowance, asks only above what was held and inside the
    /// ceiling, none twice, and reaches an episode it was shown or the
    /// one held: never one nobody confirmed.
    #[test]
    fn the_walk_reaches_only_what_was_confirmed(
        cap in proptest::option::of(0u32..400),
        held in 0u32..400,
        has in proptest::collection::vec(any::<bool>(), 2_048),
    ) {
        let held = held.min(cap.unwrap_or(u32::MAX));
        let (through, asked, _) = walked(held, cap, |e| has.get(e as usize).copied().unwrap_or(false));
        prop_assert!(asked.len() <= MAX_ASKS as usize);
        prop_assert!(through >= held);
        prop_assert!(cap.is_none_or(|cap| through <= cap));
        prop_assert!(through == held || (asked.contains(&through) && has[through as usize]));
        let mut once = asked.clone();
        once.sort_unstable();
        once.dedup();
        prop_assert_eq!(once.len(), asked.len(), "asked twice: {:?}", asked);
        prop_assert!(asked.iter().all(|e| *e > held && cap.is_none_or(|cap| *e <= cap)));
    }

    /// A walk stopped at any ask still reaches only what it was shown.
    #[test]
    fn a_walk_stopped_short_keeps_what_it_confirmed(
        cap in proptest::option::of(1u32..400),
        end in 0u32..400,
        asks in 0usize..20,
    ) {
        let mut walk = Walk::from(0, cap);
        for _ in 0..asks {
            let Step::Ask(episode) = walk.step() else { break };
            if episode <= end {
                walk.present(episode);
            } else {
                walk.absent(episode);
            }
        }
        prop_assert!(walk.through() <= end);
    }
}

/// A run from episode 1 to `end` but for single holes, none at its end.
fn run_with_holes() -> impl Strategy<Value = (u32, Vec<u32>)> {
    (3u32..5_000).prop_flat_map(|end| {
        (
            Just(end),
            proptest::collection::btree_set(2u32..end, 0..4).prop_map(|holes| {
                holes.into_iter().fold(Vec::new(), |mut kept, h| {
                    if kept.last().is_none_or(|last: &u32| h > last + 1) {
                        kept.push(h);
                    }
                    kept
                })
            }),
        )
    })
}

/// A long run with no ceiling whose holes sit at or beside episodes a
/// first visit asks for, where its walk is cut often.
fn run_a_walk_meets_holes_in() -> impl Strategy<Value = (u32, Vec<u32>)> {
    (1_024u32..5_000).prop_flat_map(|end| {
        let (_, asked, _) = walked(0, None, |e| e >= 1 && e <= end);
        let near: Vec<u32> = asked
            .iter()
            .flat_map(|a| [a - 1, *a, a + 1])
            .filter(|h| *h >= 2 && *h < end)
            .collect::<std::collections::BTreeSet<_>>()
            .into_iter()
            .collect();
        let most = near.len().min(4);
        (
            Just(end),
            proptest::sample::subsequence(near, 1..=most).prop_map(|holes| {
                holes.into_iter().fold(Vec::new(), |mut kept, h| {
                    if kept.last().is_none_or(|last: &u32| h > last + 1) {
                        kept.push(h);
                    }
                    kept
                })
            }),
        )
    })
}

proptest! {
    /// On long runs whose holes are where a first visit meets them, so
    /// its walk is often cut: checks again reach the run's end within
    /// two, each from the reach the last widened, and stay there.
    #[test]
    fn checks_again_get_past_where_a_walk_met_holes(
        (end, holes) in run_a_walk_meets_holes_in(),
    ) {
        let has = |e: u32| e >= 1 && e <= end && !holes.contains(&e);
        let (mut kept, _, mut ended) = walked(0, None, has);
        let mut through = kept;
        let mut checks = 0;
        while !(ended && through == end) {
            checks += 1;
            prop_assert!(checks <= 2, "end {} holes {:?} kept {}", end, holes, kept);
            (through, _, ended) = rechecked(kept, None, has);
            kept = kept.max(through);
        }
        let (again, asked, ended) = rechecked(kept, None, has);
        prop_assert!(ended, "{:?}", asked);
        prop_assert_eq!(again, end);
    }

    /// However a first visit was cut, checks again reach the run's end,
    /// or the ceiling, within two, each from the reach the last widened,
    /// and a check again after that stays there.
    #[test]
    fn checks_again_reach_the_end_a_cut_walk_stopped_short_of(
        cap in cap(),
        (end, holes) in run_with_holes(),
    ) {
        let has = |e: u32| e >= 1 && e <= end && !holes.contains(&e);
        let want = match cap {
            Some(cap) if cap >= 1 && cap <= end && holes.contains(&cap) => cap - 1,
            Some(cap) => end.min(cap),
            None => end,
        };
        let (mut kept, _, mut ended) = walked(0, cap, has);
        let mut through = kept;
        let mut checks = 0;
        while !(ended && through == want) {
            checks += 1;
            prop_assert!(checks <= 2, "end {} holes {:?} cap {:?} kept {}", end, holes, cap, kept);
            (through, _, ended) = rechecked(kept, cap, has);
            kept = kept.max(through);
        }
        let (again, asked, ended) = rechecked(kept, cap, has);
        prop_assert!(ended, "{:?}", asked);
        prop_assert_eq!(again, want);
    }

    /// Whatever the source answers and whatever was kept, a check again
    /// stops inside its allowance, asks inside the ceiling, none twice,
    /// and reaches only an episode it was shown: what was kept is asked
    /// again, never taken on trust.
    #[test]
    fn a_check_again_reaches_only_what_it_was_shown(
        cap in proptest::option::of(0u32..400),
        kept in 0u32..600,
        has in proptest::collection::vec(any::<bool>(), 2_048),
    ) {
        let answers = |e: u32| has.get(e as usize).copied().unwrap_or(false);
        let (through, asked, _) = rechecked(kept, cap, answers);
        prop_assert!(asked.len() <= MAX_ASKS as usize);
        prop_assert!(cap.is_none_or(|cap| through <= cap));
        prop_assert!(through == 0 || (asked.contains(&through) && answers(through)));
        let mut once = asked.clone();
        once.sort_unstable();
        once.dedup();
        prop_assert_eq!(once.len(), asked.len(), "asked twice: {:?}", asked);
        prop_assert!(asked.iter().all(|e| *e >= 1 && cap.is_none_or(|cap| *e <= cap)));
    }
}
