//! The trusts as a listing: one line per trust, the shape
//! `trusts.tsv` is committed in.

use super::{Trust, CHECKED, TRUSTED};

/// One trust as the listing writes it: whose it is, which check, the
/// choice, and the evidence.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Line<'a> {
    /// The source's label, or the registry's own name for a trust the
    /// order rests on.
    pub source: &'a str,
    /// The check's name.
    pub check: &'a str,
    /// [`CHECKED`] or [`TRUSTED`].
    pub standing: &'a str,
    /// The measurement's name.
    pub study: &'a str,
    /// What the measurement counted.
    pub sample: &'a str,
    /// The day it was measured.
    pub measured_on: &'a str,
}

impl<'a> Line<'a> {
    /// The line for `source`'s `check`, declared as `trust`.
    #[must_use]
    pub const fn of(source: &'a str, check: &'a str, trust: &'a Trust) -> Self {
        let because = trust.because();
        Self {
            source,
            check,
            standing: trust.standing(),
            study: because.study,
            sample: because.sample,
            measured_on: because.measured_on,
        }
    }

    /// The fields in the order a line carries them.
    #[must_use]
    pub const fn fields(&self) -> [&'a str; 6] {
        [
            self.source,
            self.check,
            self.standing,
            self.study,
            self.sample,
            self.measured_on,
        ]
    }

    /// Whether the line can be written, read back and drawn as a row
    /// of the documented table: no field is empty or carries a tab, a
    /// line break or a table bar, the choice is one of the two, and
    /// the day is a date ([`is_date`]).
    #[must_use]
    pub fn well_formed(&self) -> bool {
        let plain = self
            .fields()
            .iter()
            .all(|f| !f.is_empty() && !f.contains(['\t', '\n', '\r', '|']));
        plain && matches!(self.standing, CHECKED | TRUSTED) && is_date(self.measured_on)
    }
}

/// The listing: one line per trust, its fields separated by tabs, each
/// line ended by a line feed. The shape `trusts.tsv` is committed in.
#[must_use]
pub fn render(lines: &[Line<'_>]) -> String {
    lines
        .iter()
        .map(|line| line.fields().join("\t") + "\n")
        .collect()
}

/// Whether `day` is written `YYYY-MM-DD` with a month from 01 to 12
/// and a day from 01 to 31. The shape and the ranges only: 31 February
/// passes, since nothing here does arithmetic on the day.
#[must_use]
pub fn is_date(day: &str) -> bool {
    let bytes = day.as_bytes();
    let shaped = bytes.len() == 10
        && bytes.iter().enumerate().all(|(at, b)| match at {
            4 | 7 => *b == b'-',
            _ => b.is_ascii_digit(),
        });
    if !shaped {
        return false;
    }
    let number =
        |from: usize| u32::from(bytes[from] - b'0') * 10 + u32::from(bytes[from + 1] - b'0');
    (1..=12).contains(&number(5)) && (1..=31).contains(&number(8))
}
