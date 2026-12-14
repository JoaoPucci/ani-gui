//! The `show` record: one show's findings, as the report's module
//! docs describe the records. Pure.

use super::found::{Control, Dub, Length, Measured};

/// The `show` record of `measured`.
#[must_use]
pub fn show(measured: &Measured) -> String {
    format!(
        "show\t{}\t{}\tkitsu={}\tsub_length={}\tdub_length={}\tdub={}\tcontrol={}\n",
        measured.mal,
        measured.title,
        if measured.kitsu_read {
            "read"
        } else {
            "unread"
        },
        length(measured.sub_length),
        length(measured.dub_length),
        dub(measured.dub),
        measured.control.map_or("-", control),
    )
}

const fn length(length: Length) -> &'static str {
    match length {
        Length::NoFile => "no_file",
        Length::NotRead => "not_read",
        Length::NoKitsuLength => "no_kitsu_length",
        Length::Near => "near",
        Length::FarConfirmed => "far_confirmed",
        Length::FarLost => "far_lost",
        Length::FarAlone => "far_alone",
    }
}

const fn dub(dub: Dub) -> &'static str {
    match dub {
        Dub::NoPage => "no_page",
        Dub::Unread => "unread",
        Dub::Fake => "fake",
        Dub::DeclaresNone => "declares_none",
        Dub::DeclaresDub => "declares_dub",
        Dub::Unclear => "unclear",
        Dub::Real => "real",
        Dub::Unsettled => "unsettled",
    }
}

const fn control(control: Control) -> &'static str {
    match control {
        Control::Caught => "caught",
        Control::Removed => "removed",
        Control::Declares => "declares",
        Control::Fixed => "fixed",
        Control::Broke => "broke",
        Control::Undecided => "undecided",
        Control::NotRun => "not_run",
    }
}

#[cfg(test)]
#[path = "record_test.rs"]
mod tests;
