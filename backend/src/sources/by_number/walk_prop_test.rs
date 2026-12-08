//! The walk over every shape of answers.

use super::tests::walked;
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
