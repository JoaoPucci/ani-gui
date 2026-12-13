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
