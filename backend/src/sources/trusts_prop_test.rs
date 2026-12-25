//! Property coverage for the listing of trusts: what is written reads
//! back field for field, a field that would break a line is refused,
//! and a day is a date by its shape and ranges alone.

use super::*;
use proptest::prelude::*;

/// A field no line breaks on: no tab, line break or table bar, and
/// not empty.
fn field() -> impl Strategy<Value = String> {
    "[^\t\n\r|]{1,24}"
}

fn day() -> impl Strategy<Value = String> {
    (0u32..=9999, 1u32..=12, 1u32..=31).prop_map(|(y, m, d)| format!("{y:04}-{m:02}-{d:02}"))
}

/// A line's six fields as one a source could declare.
fn fields() -> impl Strategy<Value = [String; 6]> {
    (
        field(),
        field(),
        prop_oneof![Just(CHECKED), Just(TRUSTED)],
        field(),
        field(),
        day(),
    )
        .prop_map(|(source, check, standing, study, sample, measured_on)| {
            [
                source,
                check,
                standing.to_string(),
                study,
                sample,
                measured_on,
            ]
        })
}

fn line(fields: &[String; 6]) -> Line<'_> {
    let [source, check, standing, study, sample, measured_on] = fields;
    Line {
        source,
        check,
        standing,
        study,
        sample,
        measured_on,
    }
}

proptest! {
    /// Whatever is declared, the listing is one line per trust, and
    /// splitting it on line feeds and tabs gives every field back, in
    /// order.
    #[test]
    fn a_listing_reads_back_field_for_field(
        declared in proptest::collection::vec(fields(), 0..8),
    ) {
        let lines: Vec<Line<'_>> = declared.iter().map(line).collect();
        for line in &lines {
            prop_assert!(line.well_formed(), "{line:?}");
        }
        let listing = render(&lines);
        prop_assert_eq!(listing.matches('\n').count(), declared.len());
        let read: Vec<Vec<&str>> = listing.lines().map(|l| l.split('\t').collect()).collect();
        let written: Vec<Vec<&str>> = declared
            .iter()
            .map(|f| f.iter().map(String::as_str).collect())
            .collect();
        prop_assert_eq!(read, written);
    }

    /// A separator inside any field, wherever it lands, and an empty
    /// field are both refused: either would write a line that reads
    /// back as something else.
    #[test]
    fn a_field_that_would_break_its_line_is_refused(
        declared in fields(),
        at in 0usize..6,
        separator in prop_oneof![Just('\t'), Just('\n'), Just('\r'), Just('|')],
        place in any::<proptest::sample::Index>(),
    ) {
        let mut broken = declared.clone();
        let boundaries: Vec<usize> = broken[at]
            .char_indices()
            .map(|(i, _)| i)
            .chain([broken[at].len()])
            .collect();
        broken[at].insert(*place.get(&boundaries), separator);
        prop_assert!(!line(&broken).well_formed(), "{broken:?}");

        let mut emptied = declared;
        emptied[at].clear();
        prop_assert!(!line(&emptied).well_formed(), "{emptied:?}");
    }

    /// Four digits, two and two between hyphens: a date exactly when
    /// the month is 1 to 12 and the day 1 to 31.
    #[test]
    fn a_shaped_day_is_a_date_exactly_within_the_ranges(
        year in 0u32..=9999,
        month in 0u32..=99,
        day in 0u32..=99,
    ) {
        let written = format!("{year:04}-{month:02}-{day:02}");
        prop_assert_eq!(
            is_date(&written),
            (1..=12).contains(&month) && (1..=31).contains(&day),
            "{}", written
        );
    }

    /// Nothing that is not ten ASCII characters in that shape is a
    /// date, whatever else it holds.
    #[test]
    fn only_the_shape_is_a_date(text in "\\PC{0,14}") {
        let chars: Vec<char> = text.chars().collect();
        let shaped = chars.len() == 10
            && chars.iter().enumerate().all(|(at, c)| match at {
                4 | 7 => *c == '-',
                _ => c.is_ascii_digit(),
            });
        if !shaped {
            prop_assert!(!is_date(&text), "{text:?}");
        }
    }

    /// A date damaged at one place is no date: a digit's place or a
    /// hyphen's holding anything else, one character fewer, or one
    /// more. Random text almost never comes near a date, so this
    /// starts from one.
    #[test]
    fn a_date_damaged_at_one_place_is_no_date(
        year in 0u32..=9999,
        month in 1u32..=12,
        day in 1u32..=31,
        at in 0usize..=10,
        stray in prop_oneof![any::<char>(), proptest::char::range('0', '9'), Just('-')],
        damage in 0u8..3,
    ) {
        let written = format!("{year:04}-{month:02}-{day:02}");
        prop_assert!(is_date(&written), "{}", written);
        let mut chars: Vec<char> = written.chars().collect();
        match damage {
            0 => {
                let place = at.min(9);
                let fits = if place == 4 || place == 7 {
                    stray == '-'
                } else {
                    stray.is_ascii_digit()
                };
                prop_assume!(!fits);
                chars[place] = stray;
            }
            1 => {
                chars.remove(at.min(9));
            }
            _ => chars.insert(at, stray),
        }
        let damaged: String = chars.into_iter().collect();
        prop_assert!(!is_date(&damaged), "{damaged:?}");
    }

    /// A trust is trusted exactly when it was declared so, and says
    /// so in the listing's word for it.
    #[test]
    fn a_trust_is_trusted_exactly_when_declared_so(
        trust_it in any::<bool>(),
    ) {
        let because = Evidence { study: "a study", sample: "a sample", measured_on: "2026-12-06" };
        let trust = if trust_it { Trust::Trusted { because } } else { Trust::Checked { because } };
        prop_assert_eq!(trust.is_trusted(), trust_it);
        prop_assert_eq!(trust.standing(), if trust_it { TRUSTED } else { CHECKED });
    }
}
