//! The `show` record.

use proptest::prelude::*;

use super::*;

fn shown(dub: Dub, sub_length: Length, control: Option<Control>) -> Measured {
    Measured {
        mal: 14_719,
        title: "JoJo".into(),
        kitsu_read: true,
        sub_length,
        dub_length: Length::Near,
        dub,
        control,
    }
}

#[test]
fn a_show_is_one_record_of_its_findings() {
    assert_eq!(
        show(&shown(Dub::Real, Length::FarLost, Some(Control::Caught))),
        "show\t14719\tJoJo\tkitsu=read\tsub_length=far_lost\tdub_length=near\tdub=real\tcontrol=caught\n"
    );
    assert_eq!(
        show(&Measured::unread(1, "Bebop", false)),
        "show\t1\tBebop\tkitsu=unread\tsub_length=not_read\tdub_length=not_read\tdub=unread\tcontrol=-\n"
    );
}

/// Every finding has its own word, so a script cutting the records
/// can tell each one apart.
#[test]
fn every_finding_has_its_own_word() {
    let lengths = [
        (Length::NoFile, "no_file"),
        (Length::NotRead, "not_read"),
        (Length::NoKitsuLength, "no_kitsu_length"),
        (Length::Near, "near"),
        (Length::FarConfirmed, "far_confirmed"),
        (Length::FarLost, "far_lost"),
        (Length::FarAlone, "far_alone"),
    ];
    let dubs = [
        (Dub::NoPage, "no_page"),
        (Dub::Unread, "unread"),
        (Dub::Fake, "fake"),
        (Dub::DeclaresNone, "declares_none"),
        (Dub::DeclaresDub, "declares_dub"),
        (Dub::Unclear, "unclear"),
        (Dub::Real, "real"),
        (Dub::Unsettled, "unsettled"),
    ];
    let controls = [
        (Control::Caught, "caught"),
        (Control::Removed, "removed"),
        (Control::Declares, "declares"),
        (Control::Fixed, "fixed"),
        (Control::Broke, "broke"),
        (Control::Undecided, "undecided"),
        (Control::NotRun, "not_run"),
    ];
    for (found, word) in lengths {
        listed_length(found);
        assert_eq!(length(found), word);
    }
    for (found, word) in dubs {
        listed_dub(found);
        assert_eq!(dub(found), word);
    }
    for (found, word) in controls {
        listed_control(found);
        assert_eq!(control(found), word);
    }
    let mut words: Vec<_> = lengths.iter().map(|(_, w)| *w).collect();
    words.sort_unstable();
    words.dedup();
    assert_eq!(words.len(), lengths.len());
    let mut words: Vec<_> = dubs.iter().map(|(_, w)| *w).collect();
    words.sort_unstable();
    words.dedup();
    assert_eq!(words.len(), dubs.len());
    let mut words: Vec<_> = controls.iter().map(|(_, w)| *w).collect();
    words.sort_unstable();
    words.dedup();
    assert_eq!(words.len(), controls.len());
}

// The tables above list every finding. A finding added to `found`
// fails these matches until it is listed here, and in the tables.

const fn listed_length(found: Length) {
    match found {
        Length::NoFile
        | Length::NotRead
        | Length::NoKitsuLength
        | Length::Near
        | Length::FarConfirmed
        | Length::FarLost
        | Length::FarAlone => {}
    }
}

const fn listed_dub(found: Dub) {
    match found {
        Dub::NoPage
        | Dub::Unread
        | Dub::Fake
        | Dub::DeclaresNone
        | Dub::DeclaresDub
        | Dub::Unclear
        | Dub::Real
        | Dub::Unsettled => {}
    }
}

const fn listed_control(found: Control) {
    match found {
        Control::Caught
        | Control::Removed
        | Control::Declares
        | Control::Fixed
        | Control::Broke
        | Control::Undecided
        | Control::NotRun => {}
    }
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

proptest! {
    /// Any show's findings, under any title the list can hold (a line
    /// of it has no tab or line break in a field), make one line of
    /// eight fields: the record's name, the show, and six findings each
    /// named before its word.
    #[test]
    fn a_show_is_always_one_line_of_eight_fields(
        mal in any::<u32>(),
        title in "[^\t\n\r]{1,30}",
        kitsu_read in any::<bool>(),
        sub_length in lengths(),
        dub_length in lengths(),
        found in dubs(),
        controlled in controls(),
    ) {
        let record = show(&Measured {
            mal,
            title: title.clone(),
            kitsu_read,
            sub_length,
            dub_length,
            dub: found,
            control: controlled,
        });
        let line = record.strip_suffix('\n');
        prop_assert!(line.is_some_and(|line| !line.contains('\n')));
        let fields: Vec<&str> = line.unwrap_or_default().split('\t').collect();
        let mal_field = mal.to_string();
        prop_assert_eq!(fields.len(), 8);
        prop_assert_eq!(fields[0], "show");
        prop_assert_eq!(fields[1], mal_field.as_str());
        prop_assert_eq!(fields[2], title.as_str());
        let named = ["kitsu=", "sub_length=", "dub_length=", "dub=", "control="];
        for (field, name) in fields[3..].iter().zip(named) {
            prop_assert!(field.starts_with(name));
        }
    }
}
