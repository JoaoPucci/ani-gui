//! The `show` record.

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
        assert_eq!(length(found), word);
    }
    for (found, word) in dubs {
        assert_eq!(dub(found), word);
    }
    for (found, word) in controls {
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
