//! What a source holds, with what it noted as not there taken out.

use super::*;

fn holding(reach: Option<u32>, absent: &[u32], extras: &[&str]) -> Holdings {
    Holdings {
        reach,
        absent: absent.to_vec(),
        extras: extras.iter().map(ToString::to_string).collect(),
        versions: Vec::new(),
    }
}

#[test]
fn a_noted_episode_within_the_reach_is_taken_out_once_and_in_order() {
    let held = holding(Some(6), &[4], &[]).taken_out(&[5, 2, 4, 9]);
    assert_eq!(held.absent, [2, 4, 5]);
    assert!(held.holds(1) && !held.holds(2) && held.holds(3) && held.holds(6));
}

#[test]
fn nothing_is_taken_out_of_a_show_whose_reach_was_not_read() {
    let held = holding(None, &[], &[]).taken_out(&[1]);
    assert_eq!(held.absent, [0_u32; 0]);
}

#[test]
fn a_source_is_noted_out_when_every_episode_it_holds_is_taken_out() {
    assert!(holding(Some(1), &[1], &[]).noted_out());
    assert!(holding(Some(3), &[3, 1, 2], &[]).noted_out());
    assert!(
        !holding(Some(3), &[1, 3], &[]).noted_out(),
        "the second plays"
    );
    assert!(
        !holding(Some(1), &[1], &["1.5"]).noted_out(),
        "its extra plays"
    );
    assert!(!holding(None, &[], &[]).noted_out(), "it may hold more");
    assert!(!holding(Some(0), &[], &[]).noted_out(), "it holds nothing");
}
