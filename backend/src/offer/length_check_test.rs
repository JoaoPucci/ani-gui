//! The length check's thresholds, at the cases the evidence names.

use super::*;

const MIN: f64 = 60.0;

#[test]
fn a_file_within_two_minutes_of_kitsu_is_not_far() {
    assert!(!far(23.0 * MIN, 24));
    assert!(!far(25.9 * MIN, 24));
}

#[test]
fn four_minutes_is_the_floor_for_a_short_episode() {
    assert!(!far(28.0 * MIN, 24), "exactly four minutes off is not far");
    assert!(far(28.0 * MIN + 1.0, 24));
    assert!(far(20.0 * MIN - 1.0, 24));
}

#[test]
fn fifteen_percent_is_the_bound_for_a_long_one() {
    // Reze's film: 90.9 against 100 is inside 15 %.
    assert!(!far(90.9 * MIN, 100));
    assert!(far(84.9 * MIN, 100));
}

#[test]
fn the_wrong_files_of_the_sample_are_far() {
    // Gintama 1, Daima 1, and Calamity 1 on one of the two sites.
    assert!(far(47.8 * MIN, 24));
    assert!(far(32.1 * MIN, 23));
    assert!(far(85.0 * MIN, 24));
}

#[test]
fn a_length_that_is_no_number_is_far() {
    assert!(far(f64::NAN, 24));
    assert!(far(f64::INFINITY, 24));
    assert!(far(-1.0, 24));
}

#[test]
fn two_files_ninety_seconds_apart_are_the_same() {
    assert!(same(24.0 * MIN, 25.5 * MIN));
    assert!(!same(24.0 * MIN, 25.5 * MIN + 1.0));
}

#[test]
fn six_percent_of_the_shorter_bounds_two_long_files() {
    // Gintama 1 on both sites, to the second.
    assert!(same(47.8 * MIN, 47.8 * MIN));
    assert!(same(100.0 * MIN, 106.0 * MIN));
    assert!(!same(100.0 * MIN, 106.1 * MIN));
}

#[test]
fn a_length_that_is_no_number_is_the_same_as_nothing() {
    assert!(!same(f64::NAN, 24.0 * MIN));
    assert!(!same(24.0 * MIN, f64::NAN));
    assert!(!same(f64::INFINITY, f64::INFINITY));
}

#[test]
fn a_second_file_the_same_length_confirms_the_first() {
    // Gintama 1: 47.8 minutes on both sites, against Kitsu's 24.
    assert_eq!(
        second(Some(47.8 * MIN), Some(47.8 * MIN + 20.0), 24),
        Second::Confirms
    );
}

#[test]
fn a_second_file_near_kitsu_replaces_a_first_that_is_not_the_same() {
    // Calamity 1: 85.0 minutes on one site, 24.6 on the other.
    assert_eq!(
        second(Some(85.0 * MIN), Some(24.6 * MIN), 24),
        Second::Replaces
    );
    // A first file that could not be measured is replaced too.
    assert_eq!(second(None, Some(24.0 * MIN), 24), Second::Replaces);
}

#[test]
fn a_second_file_far_too_and_not_the_same_says_nothing() {
    assert_eq!(
        second(Some(85.0 * MIN), Some(47.8 * MIN), 24),
        Second::SaysNothing
    );
    assert_eq!(second(Some(85.0 * MIN), None, 24), Second::SaysNothing);
    assert_eq!(second(None, None, 24), Second::SaysNothing);
}

#[test]
fn the_same_length_confirms_even_when_both_are_near() {
    // Confirming is asked first: two files the same length near
    // Kitsu's confirm each other, as the walk reads it.
    assert_eq!(
        second(Some(24.0 * MIN), Some(24.2 * MIN), 24),
        Second::Confirms
    );
}
