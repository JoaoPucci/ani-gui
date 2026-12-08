//! The order a source is asked in for how far it goes, on the shapes
//! a site's episodes come in.

use super::*;

/// The walk from `held` under `cap`, each ask answered by `has`, to
/// where it stops: the episode reached, the episodes asked in order,
/// and whether it ran to its end rather than being cut.
pub(super) fn walked(
    held: u32,
    cap: Option<u32>,
    has: impl Fn(u32) -> bool,
) -> (u32, Vec<u32>, bool) {
    driven(Walk::from(held, cap), has)
}

/// The walk of a check again whose kept reach names `kept`, as
/// [`walked`] drives it.
pub(super) fn rechecked(
    kept: u32,
    cap: Option<u32>,
    has: impl Fn(u32) -> bool,
) -> (u32, Vec<u32>, bool) {
    driven(Walk::rechecking(kept, cap), has)
}

fn driven(mut walk: Walk, has: impl Fn(u32) -> bool) -> (u32, Vec<u32>, bool) {
    let mut asked = Vec::new();
    loop {
        match walk.step() {
            Step::Ask(episode) => {
                asked.push(episode);
                if has(episode) {
                    walk.present(episode);
                } else {
                    walk.absent(episode);
                }
                assert!(asked.len() <= 80, "the walk does not stop: {asked:?}");
            }
            Step::Ended => return (walk.through(), asked, true),
            Step::Cut => return (walk.through(), asked, false),
        }
    }
}

fn ended(held: u32, cap: Option<u32>, has: impl Fn(u32) -> bool) -> (u32, Vec<u32>) {
    let (through, asked, ended) = walked(held, cap, has);
    assert!(ended, "cut after {asked:?}");
    (through, asked)
}

#[test]
fn a_show_whose_newest_the_source_carries_costs_one_ask() {
    assert_eq!(ended(0, Some(12), |_| true), (12, vec![12]));
    assert_eq!(ended(11, Some(12), |_| true), (12, vec![12]));
}

#[test]
fn a_reach_that_covers_the_ceiling_asks_nothing() {
    assert_eq!(ended(12, Some(12), |_| false), (12, vec![]));
    assert_eq!(ended(40, Some(12), |_| false), (12, vec![]));
    assert_eq!(ended(0, Some(0), |_| true), (0, vec![]));
}

#[test]
fn the_newest_missing_is_asked_for_and_then_the_one_before() {
    // Nothing confirmed yet: whether the audio is there at all, then
    // the usual lag of one.
    assert_eq!(ended(0, Some(12), |e| e <= 11), (11, vec![12, 1, 11]));
    // The one before already confirmed: the newest alone, as there is
    // nothing past the ceiling to ask.
    assert_eq!(ended(11, Some(12), |e| e <= 11), (11, vec![12]));
}

#[test]
fn a_show_the_source_does_not_carry_costs_the_ceiling_and_the_first_episode() {
    assert_eq!(ended(0, Some(1_180), |_| false), (0, vec![1_180, 1]));
    assert_eq!(ended(0, Some(1), |_| false), (0, vec![1]));
    // A first episode missing is the end whatever comes after it:
    // the one place a single absence ends the run.
    assert_eq!(ended(0, Some(5), |e| (2..=4).contains(&e)), (0, vec![5, 1]));
    assert_eq!(ended(0, None, |e| e >= 2), (0, vec![1]));
}

#[test]
fn a_dub_far_behind_is_found_by_halving() {
    let (through, asked) = ended(0, Some(1_180), |e| e <= 1_150);
    assert_eq!(through, 1_150);
    assert!(asked.len() <= 16, "{asked:?}");
}

#[test]
fn a_hole_is_not_the_end_of_the_run() {
    // Episode 16 is missing and 17 is there: the run goes on past it.
    assert_eq!(
        ended(15, None, |e| e != 16 && e <= 19),
        (19, vec![16, 17, 19, 23, 21, 20])
    );
}

#[test]
fn two_missing_in_a_row_end_the_run_and_what_lies_past_them_is_not_read() {
    // Deliberately incomplete: episodes 25 to 30 are there, and the
    // walk reads the run as ending at 12.
    let (through, asked) = ended(0, Some(36), |e| e <= 12 || (25..=30).contains(&e));
    assert_eq!(through, 12);
    assert_eq!(asked, vec![36, 1, 35, 18, 9, 13, 11, 12, 14]);
}

#[test]
fn with_no_ceiling_the_walk_goes_up_from_the_reach_kept_and_then_halves() {
    // r+1, r+2, r+4, … until one is missing, then halving.
    assert_eq!(ended(10, None, |e| e <= 12), (12, vec![11, 12, 14, 13]));
    // A weekly show: the new episode, the one after it, and the one
    // after that to see the run has ended.
    assert_eq!(ended(12, None, |e| e <= 13), (13, vec![13, 14, 15]));
    // A long-runner on a first visit.
    let (through, asked) = ended(0, None, |e| e <= 1_000);
    assert_eq!(through, 1_000);
    assert_eq!(
        &asked[..11],
        &[1, 2, 4, 8, 16, 32, 64, 128, 256, 512, 1_024]
    );
    assert!(asked.len() <= 2 * 11 + 1, "{asked:?}");
}

#[test]
fn a_walk_that_would_go_on_is_cut_at_its_allowance() {
    // Every other episode missing: each hole costs another ask, and
    // the walk stops at its allowance with what it confirmed.
    let (through, asked, ended) = walked(0, None, |e| e % 2 == 1);
    assert!(!ended);
    assert_eq!(asked.len(), MAX_ASKS as usize);
    assert!(through % 2 == 1 && asked.contains(&through), "{through}");
}

#[test]
fn a_walk_at_the_last_number_asks_nothing_past_it() {
    let (through, asked) = ended(u32::MAX - 1, None, |_| true);
    assert_eq!(through, u32::MAX);
    assert_eq!(asked, vec![u32::MAX]);
}

#[test]
fn a_hole_met_while_halving_a_long_run_can_spend_the_allowance() {
    // 1 to 1539 but 1536, no ceiling: the hole is met halving down
    // from 2048, the run above it is halved again, and confirming the
    // end would be the 33rd request. The walk stops with 1539 seen
    // and does not say the run ended there.
    let (through, asked, ended) = walked(0, None, |e| (1..=1539).contains(&e) && e != 1536);
    assert_eq!(through, 1539);
    assert_eq!(asked.len(), MAX_ASKS as usize);
    assert!(!ended);
}

#[test]
fn a_check_again_asks_after_the_ceiling_for_what_was_kept_then_walks_on() {
    // Kept through 10 under a ceiling of 12 the site lacks: the
    // ceiling, then 10 again, then on from it.
    let (through, asked, ended) = rechecked(10, Some(12), |e| (1..=11).contains(&e));
    assert_eq!((through, ended), (11, true));
    assert_eq!(asked[..2], [12, 10]);
    // A ceiling the site has ends it alone.
    assert_eq!(rechecked(10, Some(12), |e| e <= 12), (12, vec![12], true));
}

#[test]
fn a_check_again_with_nothing_kept_is_a_first_visit() {
    let has = |e: u32| (1..=300).contains(&e) && e != 77;
    assert_eq!(rechecked(0, None, has), walked(0, None, has));
    assert_eq!(rechecked(0, Some(250), has), walked(0, Some(250), has));
}

#[test]
fn a_long_run_whose_holes_cut_twice_is_reached_by_the_second_check_again() {
    // 1 to 2978 without 1024, 2050 and 2816, no ceiling: the first
    // visit is cut, the first check again is cut further on, and the
    // second reaches the end.
    let has = |e: u32| (1..=2978).contains(&e) && ![1024, 2050, 2816].contains(&e);
    let (first, _, ended) = walked(0, None, has);
    assert!(!ended);
    let (again, _, ended) = rechecked(first, None, has);
    assert!(!ended && again > first, "{first} then {again}");
    let (last, _, ended) = rechecked(again, None, has);
    assert_eq!((last, ended), (2978, true));
}
