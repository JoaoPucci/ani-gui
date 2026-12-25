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

proptest! {
    /// A hole noted again counts as a change to what the steps route
    /// reads exactly when the note it replaces no longer answered at the
    /// time of the new one: a hole still standing, noted again, is the
    /// same hole.
    #[test]
    fn a_hole_noted_again_moves_the_steps_only_once_its_note_lapsed(
        at in 1_000_000u64..2_000_000_000,
        later in 0u64..(3 * NOT_THERE_SECS),
        length in proptest::option::of(1u32..10_000),
    ) {
        let was = Notes { not_there_at: Some(at), length_secs: length, ..Notes::default() };
        let now = Notes { not_there_at: Some(at + later), length_secs: length, ..Notes::default() };
        prop_assert_eq!(
            super::anywhere::steps_read_moved(&was, &now),
            later >= NOT_THERE_SECS
        );
    }

    /// Whatever the holes, a length that changes is a change.
    #[test]
    fn a_length_that_changes_always_moves_the_steps(
        was_at in proptest::option::of(1_000_000u64..2_000_000_000),
        now_at in proptest::option::of(1_000_000u64..2_000_000_000),
        was_len in proptest::option::of(1u32..10_000),
        now_len in proptest::option::of(1u32..10_000),
    ) {
        prop_assume!(was_len != now_len);
        let was = Notes { not_there_at: was_at, length_secs: was_len, ..Notes::default() };
        let now = Notes { not_there_at: now_at, length_secs: now_len, ..Notes::default() };
        prop_assert!(super::anywhere::steps_read_moved(&was, &now));
    }
}
