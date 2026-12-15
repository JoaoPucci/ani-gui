//! A trust's expiry, on the days the release gate documents.

use super::*;
use crate::account::episode_map_rules::days::days;

fn on(date: &str) -> i64 {
    days(Some(date)).expect("a date")
}

#[test]
fn evidence_holds_three_calendar_months_to_the_day() {
    assert_eq!(
        expiry("2026-12-06", on("2026-12-06")),
        Some(Expiry {
            good_through: "2027-03-06".into(),
            days_left: 90,
            dated_ahead: false,
        })
    );
}

#[test]
fn a_day_the_month_lacks_is_cut_to_its_last_day() {
    let good = |measured: &str| expiry(measured, 0).map(|e| e.good_through);
    assert_eq!(good("2026-11-30").as_deref(), Some("2027-02-28"));
    assert_eq!(good("2027-11-30").as_deref(), Some("2028-02-29"));
    assert_eq!(good("2026-05-31").as_deref(), Some("2026-08-31"));
    assert_eq!(good("2026-03-31").as_deref(), Some("2026-06-30"));
}

#[test]
fn the_last_good_day_passes_and_the_day_after_is_expired() {
    let last = expiry("2026-12-06", on("2027-03-06")).expect("a date");
    assert_eq!(last.days_left, 0);
    assert!(!last.expired());
    let after = expiry("2026-12-06", on("2027-03-07")).expect("a date");
    assert_eq!(after.days_left, -1);
    assert!(after.expired());
}

#[test]
fn a_day_that_is_no_date_has_no_expiry() {
    for bad in ["", "2026-13-01", "2026-02-30", "2026-12", "06/12/2026"] {
        assert_eq!(expiry(bad, 0), None, "{bad}");
    }
}

#[test]
fn every_trusted_line_in_the_tree_has_an_expiry() {
    for line in crate::sources::registry::trust_lines() {
        if line.standing == crate::sources::trusts::TRUSTED {
            assert!(expiry(line.measured_on, 0).is_some(), "{line:?}");
        }
    }
}

#[test]
fn a_measurement_dated_after_today_fails_the_gate() {
    // The gate refuses a trusted line dated after the day it is given,
    // which would keep a trust fresh for as long as the date is wrong.
    let ahead = expiry("2026-12-06", on("2026-12-05")).expect("a date");
    assert!(ahead.dated_ahead);
    assert!(ahead.expired());
    let same_day = expiry("2026-12-06", on("2026-12-06")).expect("a date");
    assert!(!same_day.expired());
}
