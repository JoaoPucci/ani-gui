//! The resume rule's pure halves.

use super::*;

#[test]
fn a_fraction_is_more_progress_than_its_floor_and_a_malformed_row_is_below_any() {
    assert!(progress_of("12.5") > progress_of("12"));
    assert_eq!(progress_of("abc"), -1.0);
    assert_eq!(progress_of(""), -1.0);
    assert!(resumes_over((None, "12.5"), (None, "12")));
    assert!(!resumes_over((None, "abc"), (None, "4")));
    assert!(resumes_over((Some(1), "1"), (None, "10")));
    assert!(!resumes_over((None, "5"), (None, "5")));
}

/// The space the renderer's `parseFloat` (`parseEpForProgress`,
/// frontend/src/lib/history/dedupe.ts) skips before a row's number:
/// JavaScript's, which holds the byte-order mark and not U+0085, as
/// `history_episode` reads a row.
#[test]
fn a_row_is_read_past_the_space_javascript_skips_and_no_other() {
    for space in ['\u{feff}', '\u{a0}', '\u{2028}', '\u{3000}', '\t'] {
        assert_eq!(progress_of(&format!("{space}12")), 12.0, "{space:?}");
    }
    // U+0085 is no space to JavaScript: the row opens with no number.
    assert_eq!(progress_of("\u{85}12"), -1.0);
}

mod moment_props {
    use super::latest_of;
    use proptest::prelude::*;

    proptest! {
        /// The row's moment is the later of what the file and the
        /// cache hold: either alone when the other has none, none
        /// when neither has one, never earlier than either.
        #[test]
        fn the_rows_moment_is_the_later_of_the_two_stores(
            file in proptest::option::of(0i64..1_000_000),
            cache in proptest::option::of(0i64..1_000_000),
        ) {
            let got = latest_of(file, cache);
            prop_assert_eq!(got, std::cmp::max(file, cache));
            prop_assert_eq!(got.is_none(), file.is_none() && cache.is_none());
            prop_assert_eq!(latest_of(cache, file), got);
        }
    }
}

mod resume_props {
    use super::{progress_of, resumes_over};
    use proptest::prelude::*;

    /// An episode number as the app writes it — a whole number, a
    /// recap's fraction — or as a user may have edited it.
    fn ep_no() -> impl Strategy<Value = String> {
        prop_oneof![
            (1u32..2000).prop_map(|n| n.to_string()),
            (1u32..2000, 1u32..10).prop_map(|(n, f)| format!("{n}.{f}")),
            "[a-z ]{0,6}".prop_map(String::from),
        ]
    }

    fn stamp() -> impl Strategy<Value = Option<i64>> {
        prop::option::of(0i64..10_000)
    }

    /// The space the renderer's `parseFloat` skips before a number:
    /// ECMAScript's WhiteSpace and LineTerminator, listed from the
    /// grammar rather than read from the code under test. It holds the
    /// byte-order mark and not U+0085.
    const JS_SPACE: &[char] = &[
        '\t', '\n', '\u{b}', '\u{c}', '\r', ' ', '\u{a0}', '\u{1680}', '\u{2000}', '\u{2001}',
        '\u{2002}', '\u{2003}', '\u{2004}', '\u{2005}', '\u{2006}', '\u{2007}', '\u{2008}',
        '\u{2009}', '\u{200a}', '\u{2028}', '\u{2029}', '\u{202f}', '\u{205f}', '\u{3000}',
        '\u{feff}',
    ];

    proptest! {
        /// A number the text begins with is the progress, exactly;
        /// text that begins with none is below every real episode.
        #[test]
        fn progress_is_the_leading_number_or_below_any(n in 1u32..2000, f in 0u32..10, tail in "[a-z ]{0,4}") {
            let whole = format!("{n}{tail}");
            prop_assert_eq!(progress_of(&whole), f64::from(n));
            let frac = format!("{n}.{f}{tail}");
            prop_assert_eq!(progress_of(&frac), format!("{n}.{f}").parse::<f64>().unwrap());
            prop_assert!(progress_of(&tail) < 1.0);
            prop_assert!(progress_of(&tail) < progress_of(&whole));
        }

        /// A row reads the same past any of JavaScript's space before
        /// it, and U+0085, no space to JavaScript, leaves it opening
        /// with no number.
        #[test]
        fn a_row_reads_alike_past_javascripts_space_and_not_past_u0085(
            raw in ep_no(),
            lead in prop::collection::vec(prop::sample::select(JS_SPACE), 0..4),
        ) {
            let lead: String = lead.into_iter().collect();
            prop_assert_eq!(progress_of(&format!("{lead}{raw}")), progress_of(&raw));
            prop_assert_eq!(progress_of(&format!("{lead}\u{85}{raw}")), -1.0);
        }

        /// The rule, as an order: a stamp beats none, a later stamp
        /// beats an earlier one, equal stamps fall to progress, and
        /// a row never resumes over itself — so of two rows exactly
        /// one resumes over the other unless they are equal on every
        /// count.
        #[test]
        fn one_of_two_rows_resumes_over_the_other_unless_equal(
            a in (stamp(), ep_no()),
            b in (stamp(), ep_no()),
        ) {
            let ab = resumes_over((a.0, &a.1), (b.0, &b.1));
            let ba = resumes_over((b.0, &b.1), (a.0, &a.1));
            prop_assert!(!resumes_over((a.0, &a.1), (a.0, &a.1)));
            let equal = a.0 == b.0 && progress_of(&a.1) == progress_of(&b.1);
            if equal {
                prop_assert!(!ab && !ba);
            } else {
                prop_assert!(ab != ba);
            }
            if a.0 != b.0 {
                prop_assert_eq!(ab, a.0 > b.0, "a stamp beats none, a later stamp an earlier");
            } else {
                prop_assert_eq!(ab, progress_of(&a.1) > progress_of(&b.1));
            }
        }
    }
}
