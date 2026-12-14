//! The counts, and what they do to the trusts.

use proptest::prelude::*;

use super::*;

fn show(dub: Dub, sub_length: Length, dub_length: Length, control: Option<Control>) -> Measured {
    Measured {
        mal: 1,
        title: "A".into(),
        kitsu_read: true,
        sub_length,
        dub_length,
        dub,
        control,
    }
}

fn clean(control: Option<Control>) -> Measured {
    show(Dub::Real, Length::Near, Length::Near, control)
}

/// `first`, then clean shows outside the control, enough of them for
/// the comparison to have decided [`MIN_COMPARED`] dubs.
fn enough(first: Measured) -> Vec<Measured> {
    let mut shows = vec![first];
    shows.resize(MIN_COMPARED, clean(None));
    shows
}

#[test]
fn the_counts_add_up_show_by_show() {
    let measured = [
        clean(Some(Control::Caught)),
        show(
            Dub::Fake,
            Length::FarLost,
            Length::Near,
            Some(Control::Fixed),
        ),
        show(Dub::NoPage, Length::FarConfirmed, Length::NoFile, None),
        show(
            Dub::DeclaresDub,
            Length::NoKitsuLength,
            Length::FarAlone,
            None,
        ),
        show(
            Dub::Unsettled,
            Length::NotRead,
            Length::Near,
            Some(Control::NotRun),
        ),
        Measured::unread(9, "B", true),
    ];
    let tally = tally(&measured);
    assert_eq!(
        tally,
        Tally {
            shows: 6,
            unread: 2,
            pages: 3,
            fakes: 1,
            compared_dubs: 2,
            no_page: 1,
            compared: 7,
            lost: 1,
            control: Controls {
                caught: 1,
                fixed: 1,
                not_run: 2,
                ..Controls::default()
            },
        }
    );
}

#[test]
fn a_clean_complete_run_with_a_caught_control_renews() {
    let measured = enough(clean(Some(Control::Caught)));
    assert_eq!(outcome(&tally(&measured)), Outcome::Renew);
    // The check convicting the control's sub against itself proves it
    // as well as a fake caught again.
    let measured = enough(clean(Some(Control::Fixed)));
    assert_eq!(outcome(&tally(&measured)), Outcome::Renew);
}

#[test]
fn a_clean_run_on_too_few_compared_dubs_renews_nothing() {
    // One fewer than the floor; and every dub declaring its tracks,
    // which settles each page and compares none.
    let mut measured = enough(clean(Some(Control::Caught)));
    measured.pop();
    assert_eq!(
        outcome(&tally(&measured)),
        Outcome::Withhold(Withheld::TooFewCompared)
    );
    let declared = vec![
        show(
            Dub::DeclaresDub,
            Length::Near,
            Length::Near,
            Some(Control::Caught)
        );
        20
    ];
    assert_eq!(
        outcome(&tally(&declared)),
        Outcome::Withhold(Withheld::TooFewCompared)
    );
    // An unclear master is answered, and compares nothing either.
    let mut unclear = enough(clean(Some(Control::Caught)));
    unclear[1].dub = Dub::Unclear;
    let tallied = tally(&unclear);
    assert_eq!((tallied.unread, tallied.pages), (0, MIN_COMPARED - 1));
    assert_eq!(
        outcome(&tallied),
        Outcome::Withhold(Withheld::TooFewCompared)
    );
}

#[test]
fn a_fake_on_the_subject_revokes_whatever_else_was_found() {
    let measured = [
        show(Dub::Fake, Length::Near, Length::Near, Some(Control::Broke)),
        Measured::unread(2, "B", false),
    ];
    assert_eq!(outcome(&tally(&measured)), Outcome::Revoke);
}

#[test]
fn a_run_with_a_show_unanswered_renews_nothing() {
    let measured = [
        clean(Some(Control::Caught)),
        Measured::unread(2, "B", false),
    ];
    assert_eq!(
        outcome(&tally(&measured)),
        Outcome::Withhold(Withheld::Incomplete)
    );
}

#[test]
fn a_run_with_no_dub_page_renews_nothing() {
    let measured = [show(
        Dub::NoPage,
        Length::Near,
        Length::NoFile,
        Some(Control::Caught),
    )];
    assert_eq!(
        outcome(&tally(&measured)),
        Outcome::Withhold(Withheld::NoPages)
    );
}

#[test]
fn a_control_that_passed_its_own_sub_withholds_even_beside_a_catch() {
    let measured = enough(clean(Some(Control::Broke)));
    let mut measured = measured;
    measured[1] = clean(Some(Control::Caught));
    assert_eq!(
        outcome(&tally(&measured)),
        Outcome::Withhold(Withheld::DetectorBroke)
    );
}

#[test]
fn a_control_that_proves_nothing_withholds() {
    for control in [
        Control::Removed,
        Control::Declares,
        Control::Undecided,
        Control::NotRun,
    ] {
        let measured = enough(clean(Some(control)));
        assert_eq!(
            outcome(&tally(&measured)),
            Outcome::Withhold(Withheld::ControlUnproven),
            "{control:?}"
        );
    }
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

fn lengths() -> impl Strategy<Value = Length> {
    prop_oneof![
        Just(Length::NoFile),
        Just(Length::NotRead),
        Just(Length::NoKitsuLength),
        Just(Length::Near),
        Just(Length::FarConfirmed),
        Just(Length::FarLost),
        Just(Length::FarAlone),
    ]
}

fn controls() -> impl Strategy<Value = Option<Control>> {
    proptest::option::of(prop_oneof![
        Just(Control::Caught),
        Just(Control::Removed),
        Just(Control::Declares),
        Just(Control::Fixed),
        Just(Control::Broke),
        Just(Control::Undecided),
        Just(Control::NotRun),
    ])
}

fn shows() -> impl Strategy<Value = Vec<Measured>> {
    proptest::collection::vec(
        (any::<bool>(), lengths(), lengths(), dubs(), controls()).prop_map(
            |(kitsu_read, sub_length, dub_length, dub, control)| Measured {
                mal: 1,
                title: "A".into(),
                kitsu_read,
                sub_length,
                dub_length,
                dub,
                control,
            },
        ),
        0..30,
    )
}

/// Runs one change away from a renewal: a clean run of
/// [`MIN_COMPARED`] shows or a few more, proven by its control, with
/// at most one show replaced by any findings at all. Most of the
/// arbitrary runs of [`shows`] are too short or too mixed to renew,
/// so these are what reach the renewing side of the outcome.
fn near_renewals() -> impl Strategy<Value = Vec<Measured>> {
    let changed = (any::<bool>(), lengths(), lengths(), dubs(), controls()).prop_map(
        |(kitsu_read, sub_length, dub_length, dub, control)| Measured {
            kitsu_read,
            ..show(dub, sub_length, dub_length, control)
        },
    );
    (
        prop_oneof![Just(Control::Caught), Just(Control::Fixed)],
        0usize..5,
        any::<prop::sample::Index>(),
        proptest::option::of(changed),
    )
        .prop_map(|(proof, extra, at, changed)| {
            let mut shows = enough(clean(Some(proof)));
            shows.resize(MIN_COMPARED + extra, clean(None));
            if let Some(changed) = changed {
                let i = at.index(shows.len());
                shows[i] = changed;
            }
            shows
        })
}

proptest! {
    /// The counts never exceed what they are counted out of.
    #[test]
    fn the_counts_are_bounded(measured in shows()) {
        let t = tally(&measured);
        let controls = measured.iter().filter(|show| show.control.is_some()).count();
        prop_assert!(t.fakes <= t.compared_dubs && t.compared_dubs <= t.pages);
        prop_assert!(t.pages + t.no_page <= t.shows);
        prop_assert!(t.lost <= t.compared && t.compared <= 2 * t.shows);
        prop_assert!(t.unread <= t.shows);
        let c = t.control;
        prop_assert_eq!(
            c.caught + c.removed + c.declares + c.fixed + c.broke + c.undecided + c.not_run,
            controls
        );
    }

    /// The trusts are renewed only by a complete run with no fake, a
    /// dub page settled, the check proven and nowhere broken; and a
    /// fake always revokes.
    #[test]
    fn renewing_needs_every_condition(
        measured in prop_oneof![shows(), near_renewals()],
    ) {
        let t = tally(&measured);
        let renew = outcome(&t) == Outcome::Renew;
        prop_assert_eq!(
            renew,
            t.fakes == 0
                && t.unread == 0
                && t.pages > 0
                && t.compared_dubs >= MIN_COMPARED
                && t.control.broke == 0
                && t.control.proven()
        );
        prop_assert_eq!(outcome(&t) == Outcome::Revoke, t.fakes > 0);
    }
}
