//! What a video source is trusted for, and on what evidence.
//!
//! Two checks can be run on a file a source serves: that a dub is not
//! the sub's audio filed under a dub address
//! ([`Trusts::dub_same_as_sub`]), and that the file is about as long
//! as the episode it was asked for ([`Trusts::length`]). For each, a
//! source is either checked or trusted, and either way the choice
//! carries the measurement it rests on ([`Evidence`]). This module is
//! the declaration; the checks that will read it are not built yet.
//!
//! Nobody is trusted by omission. [`Trusts`] has no `Default` and is
//! not `Clone`, a declaration writes every field, and
//! `tests/arch/source_trusts.sh` refuses the struct-update shorthand
//! in the files that declare a trust. A source added later does not
//! compile until someone has chosen, for each check, and written down
//! why.
//!
//! The declarations are listed one per line ([`Line`], [`render`]),
//! and a test holds the listing to the committed `trusts.tsv`, so a
//! new source or a changed trust is a diff in a file a reviewer reads.

/// The measurement a trust rests on.
#[derive(Debug, PartialEq, Eq)]
pub struct Evidence {
    /// The measurement's name, as `docs/sources.md` describes it.
    pub study: &'static str,
    /// What was counted, in the measurement's own numbers.
    pub sample: &'static str,
    /// The day it was measured, `YYYY-MM-DD`, in Japan Standard Time.
    pub measured_on: &'static str,
}

/// Whether a check runs on a source's files.
#[derive(Debug, PartialEq, Eq)]
pub enum Trust {
    /// The check runs on this source's files.
    Checked {
        /// Why: what the source was measured doing, or why checking
        /// it costs too little to leave out.
        because: Evidence,
    },
    /// The check does not run on this source's files.
    Trusted {
        /// The measurement the source earned that on.
        because: Evidence,
    },
}

impl Trust {
    /// The evidence the choice rests on.
    #[must_use]
    pub const fn because(&self) -> &Evidence {
        match self {
            Self::Checked { because } | Self::Trusted { because } => because,
        }
    }

    /// Whether the check is left out for the source.
    #[must_use]
    pub const fn is_trusted(&self) -> bool {
        matches!(self, Self::Trusted { because: _ })
    }

    /// The choice as the listing writes it: `checked` or `trusted`.
    #[must_use]
    pub const fn standing(&self) -> &'static str {
        if self.is_trusted() {
            TRUSTED
        } else {
            CHECKED
        }
    }
}

/// How the listing writes a check that runs.
pub const CHECKED: &str = "checked";

/// How the listing writes a check that is left out.
pub const TRUSTED: &str = "trusted";

/// What one source is trusted for: one choice per check, each written
/// out where the source is declared.
#[derive(Debug, PartialEq, Eq)]
pub struct Trusts {
    /// Whether a dub file from this source is compared with the
    /// source's own sub before it is taken for a dub.
    pub dub_same_as_sub: Trust,
    /// Whether a file's length is compared with the length Kitsu
    /// gives the episode.
    pub length: Trust,
}

impl Trusts {
    /// Every check under the name the listing gives it, in the order
    /// the listing writes them. The fields are taken apart by name,
    /// so a check added to the struct does not compile until it is
    /// listed here.
    #[must_use]
    pub const fn checks(&self) -> [(&'static str, &Trust); 2] {
        let Self {
            dub_same_as_sub,
            length,
        } = self;
        [("dub_same_as_sub", dub_same_as_sub), ("length", length)]
    }
}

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

#[cfg(test)]
#[path = "trusts_test.rs"]
mod tests;

#[cfg(test)]
#[path = "trusts_prop_test.rs"]
mod prop_tests;
