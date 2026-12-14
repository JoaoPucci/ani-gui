//! The expiry rule over every day.

use proptest::prelude::*;

use super::*;
use crate::account::episode_map_calendar::days_in_month;
use crate::account::episode_map_rules::days::days;

proptest! {
    /// Good through the same day three months on, cut to the month's
    /// last day; the days left count to it from today, and it has
    /// expired exactly once today is past it, or before it was measured.
    #[test]
    fn good_through_three_months_on_and_expired_past_it(
        year in 1990i32..2200,
        month in 1u32..=12,
        day in 1u32..=31,
        today in 0i64..120_000,
    ) {
        prop_assume!(day <= days_in_month(year, month));
        let measured = format!("{year:04}-{month:02}-{day:02}");
        let found = expiry(&measured, today).expect("a date");
        let (to_year, to_month) = if month > 9 { (year + 1, month - 9) } else { (year, month + 3) };
        let to_day = day.min(days_in_month(to_year, to_month));
        let want = format!("{to_year:04}-{to_month:02}-{to_day:02}");
        prop_assert_eq!(&found.good_through, &want);
        let last = days(Some(&want)).expect("a date");
        prop_assert_eq!(found.days_left, last - today);
        // The gate also refuses a line measured after the day it is given.
        let measured_day = days(Some(&measured)).expect("a date");
        prop_assert_eq!(found.dated_ahead, measured_day > today);
        prop_assert_eq!(found.expired(), today > last || measured_day > today);
        let held = last - days(Some(&measured)).expect("a date");
        prop_assert!((89..=92).contains(&held), "{held}");
    }
}
