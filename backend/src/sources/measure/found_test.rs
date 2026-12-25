//! What each answer comes to: the dub check's, the positive control's
//! and the length check's.

use proptest::prelude::*;

use super::*;
use crate::sources::dub::Judgment;

const MIN: f64 = 60.0;

fn examined(judged: Judged, declared: Option<Declared>) -> Examined {
    Examined {
        judgment: Judgment {
            judged,
            unchecked: false,
        },
        declared,
    }
}

const PLAYS: Judged = Judged::Plays;

#[test]
fn a_dub_check_comes_to_what_decided_it() {
    let cases = [
        (
            Judged::NotADub { sub_served: true },
            Some(Declared::Silent),
            Some(Kept::SameAsSub),
            Dub::Fake,
        ),
        (
            Judged::NotADub { sub_served: false },
            Some(Declared::No),
            None,
            Dub::DeclaresNone,
        ),
        (
            PLAYS,
            Some(Declared::Yes),
            Some(Kept::Real),
            Dub::DeclaresDub,
        ),
        (PLAYS, Some(Declared::Silent), Some(Kept::Real), Dub::Real),
        // The comparison could not finish: nothing kept.
        (PLAYS, Some(Declared::Silent), None, Dub::Unsettled),
        // Tracks that say no language: settled for good, and by
        // nothing.
        (PLAYS, Some(Declared::Unclear), None, Dub::Unclear),
        // No master read.
        (PLAYS, None, None, Dub::Unsettled),
        // Kept as unchecked: the check never ran.
        (
            PLAYS,
            Some(Declared::Silent),
            Some(Kept::Unchecked),
            Dub::Unsettled,
        ),
    ];
    for (judged, declared, kept, expected) in cases {
        assert_eq!(
            dub(&examined(judged, declared), kept),
            expected,
            "{judged:?} {declared:?} {kept:?}"
        );
    }
}

#[test]
fn the_control_is_caught_removed_declared_fixed_or_broke() {
    use Control as C;
    let cases = [
        (Dub::Fake, None, C::Caught),
        (Dub::NoPage, None, C::Removed),
        (Dub::DeclaresDub, None, C::Declares),
        (Dub::DeclaresNone, None, C::Declares),
        (Dub::Unclear, None, C::Declares),
        (Dub::Real, Some(Dub::Fake), C::Fixed),
        (Dub::Real, Some(Dub::Real), C::Broke),
        (Dub::Real, Some(Dub::Unsettled), C::Undecided),
        (Dub::Real, Some(Dub::DeclaresDub), C::Undecided),
        (Dub::Real, None, C::Undecided),
        (Dub::Unread, None, C::NotRun),
        (Dub::Unsettled, None, C::NotRun),
    ];
    for (found, itself, expected) in cases {
        assert_eq!(control(found, itself), expected, "{found:?} {itself:?}");
    }
}

#[test]
fn a_file_near_kitsu_is_settled_and_a_far_one_is_not() {
    assert_eq!(settled(Some(24), Some(23.7 * MIN)), Some(Length::Near));
    assert_eq!(settled(Some(24), Some(85.0 * MIN)), None);
    assert_eq!(settled(None, Some(85.0 * MIN)), Some(Length::NoKitsuLength));
    assert_eq!(settled(Some(24), None), Some(Length::NotRead));
}

#[test]
fn a_far_file_is_what_the_other_file_says_of_it() {
    assert_eq!(after(Second::Confirms), Length::FarConfirmed);
    assert_eq!(after(Second::Replaces), Length::FarLost);
    assert_eq!(after(Second::SaysNothing), Length::FarAlone);
}

#[test]
fn a_show_is_complete_when_everything_asked_was_answered() {
    let whole = Measured {
        mal: 1,
        title: "A".into(),
        kitsu_read: true,
        sub_length: Length::Near,
        dub_length: Length::NoFile,
        dub: Dub::NoPage,
        control: Some(Control::NotRun),
    };
    assert!(whole.complete(), "no dub page, and the control unread");
    let unclear = Measured {
        dub: Dub::Unclear,
        ..whole.clone()
    };
    assert!(unclear.complete(), "asking again would find the same");
    assert!(!Dub::Unclear.page(), "no page the check settled");
    for broken in [
        Measured {
            kitsu_read: false,
            ..whole.clone()
        },
        Measured {
            sub_length: Length::NotRead,
            ..whole.clone()
        },
        Measured {
            dub_length: Length::NotRead,
            ..whole.clone()
        },
        Measured {
            dub: Dub::Unsettled,
            ..whole.clone()
        },
        Measured {
            dub: Dub::Unread,
            ..whole.clone()
        },
        Measured::unread(1, "A", true),
    ] {
        assert!(!broken.complete(), "{broken:?}");
    }
    assert_eq!(
        Measured::unread(1, "A", false).control,
        None,
        "a show outside the control has no control's answer"
    );
}

fn dubs() -> impl Strategy<Value = Dub> {
    prop_oneof![
        Just(Dub::NoPage),
        Just(Dub::Unread),
        Just(Dub::Fake),
        Just(Dub::DeclaresNone),
        Just(Dub::DeclaresDub),
        Just(Dub::Unclear),
        Just(Dub::Real),
        Just(Dub::Unsettled),
    ]
}

fn judged() -> impl Strategy<Value = Judged> {
    prop_oneof![
        Just(Judged::Plays),
        Just(Judged::NotADub { sub_served: true }),
        Just(Judged::NotADub { sub_served: false }),
    ]
}

fn declared() -> impl Strategy<Value = Option<Declared>> {
    proptest::option::of(prop_oneof![
        Just(Declared::Yes),
        Just(Declared::Unclear),
        Just(Declared::No),
        Just(Declared::Silent),
    ])
}

fn kept() -> impl Strategy<Value = Option<Kept>> {
    proptest::option::of(prop_oneof![
        Just(Kept::Real),
        Just(Kept::SameAsSub),
        Just(Kept::Unchecked),
    ])
}

fn seconds() -> impl Strategy<Value = Second> {
    prop_oneof![
        Just(Second::Confirms),
        Just(Second::Replaces),
        Just(Second::SaysNothing),
    ]
}

proptest! {
    /// A fake is exactly the sub served as the dub; a real dub is
    /// exactly a silent file the comparison kept as one; and nothing
    /// the check let play is counted as having convicted.
    #[test]
    fn a_dub_check_counts_only_what_decided_it(
        judged in judged(),
        declared in declared(),
        kept in kept(),
    ) {
        let found = dub(&examined(judged, declared), kept);
        prop_assert_eq!(found == Dub::Fake, judged == Judged::NotADub { sub_served: true });
        prop_assert_eq!(
            found == Dub::Real,
            judged == Judged::Plays
                && declared == Some(Declared::Silent)
                && kept == Some(Kept::Real)
        );
        prop_assert_eq!(found == Dub::DeclaresDub, judged == Judged::Plays && declared == Some(Declared::Yes));
    }

    /// A far file's three answers stay three: none is read as another.
    #[test]
    fn a_far_files_answers_stay_apart(a in seconds(), b in seconds()) {
        prop_assert_eq!(after(a) == after(b), a == b);
        prop_assert!(after(a).compared());
    }

    /// A caught fake is caught whatever else was asked, and only a
    /// fake is.
    #[test]
    fn only_a_fake_is_caught(found in dubs(), itself in proptest::option::of(dubs())) {
        prop_assert_eq!(control(found, itself) == Control::Caught, found == Dub::Fake);
    }

    /// The sub against itself decides only a dub found real.
    #[test]
    fn the_sub_against_itself_decides_only_a_real_dub(
        found in dubs(),
        a in proptest::option::of(dubs()),
        b in proptest::option::of(dubs()),
    ) {
        if found != Dub::Real {
            prop_assert_eq!(control(found, a), control(found, b));
        }
    }

    /// The check is said to have broken only when a real dub's source
    /// passed its own sub as a dub too.
    #[test]
    fn broke_needs_both_to_pass(found in dubs(), itself in proptest::option::of(dubs())) {
        prop_assert_eq!(
            control(found, itself) == Control::Broke,
            found == Dub::Real && itself == Some(Dub::Real)
        );
    }

    /// A far file is never settled, and a near one always is.
    #[test]
    fn settled_is_the_length_checks_far(minutes in 1u32..300, tenths in 0u32..200_000) {
        let secs = f64::from(tenths) / 10.0;
        let far = crate::offer::length_check::far(secs, minutes);
        prop_assert_eq!(settled(Some(minutes), Some(secs)).is_none(), far);
    }
}
