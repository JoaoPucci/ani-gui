//! Property coverage for how long each kind of note answers.

use proptest::prelude::*;

use super::*;

proptest! {
    /// Each kind answers from the moment it was noted for its own span,
    /// and not before: a clock set back keeps nothing for good.
    #[test]
    fn each_kind_answers_for_its_span_from_when_it_was_noted(
        at in 1_000_000u64..2_000_000_000,
        offset in -100_000i64..4_000_000,
    ) {
        let now = at.saturating_add_signed(offset);
        let notes = Notes {
            not_there_at: Some(at),
            length_secs: Some(1_440),
            bad_at: Some(at),
            subtitles: Some((vec!["en".into()], at)),
        };
        let within = |span: u64| now >= at && now - at < span;
        prop_assert_eq!(notes.not_there(now), within(NOT_THERE_SECS));
        prop_assert_eq!(notes.bad(now), within(BAD_SECS));
        prop_assert_eq!(notes.subtitles(now).is_some(), within(SUBTITLES_SECS));
        prop_assert_eq!(notes.length(), Some(1_440.0));
    }

    /// Nothing noted answers nothing, at any time.
    #[test]
    fn nothing_noted_answers_nothing(now in any::<u64>()) {
        let notes = Notes::default();
        prop_assert!(!notes.not_there(now));
        prop_assert!(!notes.bad(now));
        prop_assert_eq!(notes.subtitles(now), None);
        prop_assert_eq!(notes.length(), None);
    }
}
