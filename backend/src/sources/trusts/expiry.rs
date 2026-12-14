//! How long a trust's evidence holds: the rule the release gate
//! applies (`tools/trust-evidence-gate.sh`), for Diagnostics to show.
//!
//! A trusted line is good through the same day of the month three
//! calendar months after it was measured, cut to that month's last day
//! where the month has no such day (measured on 30 November, good
//! through 28 February, or the 29th in a leap year). The gate passes on
//! the last good day and refuses a release from the day after, and
//! refuses a line measured after the day it is given. A
//! checked line has no gate: nothing is left out on its word.

/// How long one trusted line's evidence holds.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Expiry {
    /// The last day the release gate passes it, `YYYY-MM-DD`.
    pub good_through: String,
    /// Days from `today` to that day: 0 on the last good day, below 0
    /// once it is past (a line dated after today has expired with days
    /// still left, [`Self::dated_ahead`]).
    pub days_left: i64,
    /// It was measured after `today`, which the gate refuses: a date
    /// written wrong would otherwise keep the trust fresh.
    pub dated_ahead: bool,
}

impl Expiry {
    /// Whether the gate refuses a release on it today.
    #[must_use]
    pub const fn expired(&self) -> bool {
        self.days_left < 0 || self.dated_ahead
    }
}

/// How long evidence measured on `measured_on` (`YYYY-MM-DD`) holds,
/// seen on `today` (days since 1970-01-01, in Japan Standard Time, as
/// the dates are written). `None` for a day that is not a date.
#[must_use]
pub fn expiry(measured_on: &str, today: i64) -> Option<Expiry> {
    use crate::account::episode_map_calendar::{days_in_month, parse_date};
    let measured = parse_date(measured_on)?;
    let day = measured.day?;
    let (year, month) = if measured.month > 9 {
        (measured.year.checked_add(1)?, measured.month - 9)
    } else {
        (measured.year, measured.month + 3)
    };
    let good_through = format!(
        "{year:04}-{month:02}-{:02}",
        day.min(days_in_month(year, month))
    );
    let last = crate::account::episode_map_rules::days::days(Some(&good_through))?;
    Some(Expiry {
        good_through,
        days_left: last - today,
        dated_ahead: crate::account::episode_map_rules::days::days(Some(measured_on))? > today,
    })
}

#[cfg(test)]
#[path = "expiry_test.rs"]
mod tests;

#[cfg(test)]
#[path = "expiry_prop_test.rs"]
mod prop_tests;
