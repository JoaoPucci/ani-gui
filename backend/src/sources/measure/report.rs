//! What a run prints. Pure.
//!
//! Every line is a record of tab-separated fields whose first field
//! says what it is, so the output can be read by a person and cut by a
//! script alike:
//!
//! - `transport`: the transport the run fetches with, first;
//! - `show`: one show's findings, as each finishes;
//! - `count` and `control`: the counts over the whole list;
//! - `outcome`: `renew`, `revoke`, or `withhold` with the reason;
//! - `say`: a sentence for the person running it;
//! - `begin` and `end`: around lines to paste, verbatim and unprefixed,
//!   `begin` naming what they are and the file they go in;
//! - `requests` and `elapsed`: what the run cost.

use std::fmt::Write as _;
use std::time::Duration;

use super::found::{Control, Dub, Length, Measured};
use super::paste::{self, Subject};
use super::tally::{outcome, tally, Controls, Outcome, Tally, Withheld, MIN_COMPARED};
use crate::sources::trusts::{render, Line};

/// Where the listing is, from the repository's root.
pub const LISTING: &str = "backend/src/sources/trusts.tsv";

/// Where the table is, from the repository's root.
pub const TABLE: &str = "docs/sources.md";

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

/// Everything a run concluded from `measured`, the shows' records
/// aside: the counts, the outcome and why, and the lines to paste,
/// written over `current`, the trusts declared now, measured on `day`.
/// `control_source` is the control's label.
#[must_use]
pub fn report(
    measured: &[Measured],
    subject: Subject<'_>,
    control_source: &str,
    current: &[Line<'_>],
    day: &str,
) -> String {
    let tally = tally(measured);
    let outcome = outcome(&tally);
    let mut out = counts(&tally);
    let _ = writeln!(out, "outcome\t{}", outcome_word(outcome));
    for sentence in says(
        measured,
        &tally,
        outcome,
        subject,
        control_source,
        current,
        day,
    ) {
        let _ = writeln!(out, "say\t{sentence}");
    }
    let changes = paste::changes(outcome, &tally, subject, day);
    if changes.is_empty() {
        return out;
    }
    let listed = paste::listing(current, &changes);
    block(&mut out, "listing", LISTING, &render(&listed));
    block(&mut out, "table", TABLE, &paste::table(&listed));
    for entry in &changes {
        let line = entry.line();
        block(
            &mut out,
            "declaration",
            &paste::declared_in(&line),
            &paste::declaration(&line),
        );
    }
    out
}

/// The `count` and `control` records.
fn counts(tally: &Tally) -> String {
    let Controls {
        caught,
        removed,
        declares,
        fixed,
        broke,
        undecided,
        not_run,
    } = tally.control;
    let records = [
        ("count", "shows", tally.shows),
        ("count", "unread", tally.unread),
        ("count", "dub_pages", tally.pages),
        ("count", "fakes", tally.fakes),
        ("count", "compared_dubs", tally.compared_dubs),
        ("count", "no_dub_page", tally.no_page),
        ("count", "lengths_compared", tally.compared),
        ("count", "lengths_lost", tally.lost),
        ("control", "caught", caught),
        ("control", "removed", removed),
        ("control", "declares", declares),
        ("control", "fixed", fixed),
        ("control", "broke", broke),
        ("control", "undecided", undecided),
        ("control", "not_run", not_run),
    ];
    records
        .iter()
        .map(|(kind, name, n)| format!("{kind}\t{name}\t{n}\n"))
        .collect()
}

const fn outcome_word(outcome: Outcome) -> &'static str {
    match outcome {
        Outcome::Renew => "renew",
        Outcome::Revoke => "revoke",
        Outcome::Withhold(Withheld::Incomplete) => "withhold\tincomplete",
        Outcome::Withhold(Withheld::NoPages) => "withhold\tno_dub_pages",
        Outcome::Withhold(Withheld::TooFewCompared) => "withhold\ttoo_few_compared",
        Outcome::Withhold(Withheld::DetectorBroke) => "withhold\tdetector_broke",
        Outcome::Withhold(Withheld::ControlUnproven) => "withhold\tcontrol_unproven",
    }
}

/// The sentences for the person running it: what the outcome is and
/// why, which shows were not answered, what became of the positive
/// control, and what to weigh.
fn says(
    measured: &[Measured],
    tally: &Tally,
    outcome: Outcome,
    subject: Subject<'_>,
    control_source: &str,
    current: &[Line<'_>],
    day: &str,
) -> Vec<String> {
    let source = subject.source;
    let mut said = vec![outcome_says(tally, outcome, source, control_source, day)];
    let unanswered: Vec<&str> = measured
        .iter()
        .filter(|show| !show.complete())
        .map(|show| show.title.as_str())
        .collect();
    if !unanswered.is_empty() {
        said.push(format!(
            "Not answered in full: {}. A show that stays so run after run belongs off the list.",
            unanswered.join("; ")
        ));
    }
    if tally.fakes == 0 && tally.compared_dubs > 0 {
        let n = tally.compared_dubs;
        said.push(format!(
            "No fake among {n} dubs the comparison decided puts {source}'s rate of fakes under \
             about {} % (three in {n}).",
            (300 + n - 1) / n
        ));
    }
    said.extend(control_says(&tally.control, control_source));
    if tally.lost > 0 {
        let granted = current
            .iter()
            .find(|line| line.check == subject.order)
            .map_or("", |line| line.sample);
        said.push(format!(
            "{} of the {} files held to Kitsu's length were the wrong file by {control_source}'s \
             file. The order's trust was granted on: {granted}.",
            tally.lost, tally.compared
        ));
    }
    if outcome == Outcome::Renew && checked_now(current, source) {
        said.push(format!(
            "{source}'s dub is checked now: pasting these lines trusts it again."
        ));
    }
    said
}

/// Whether `source`'s dub is listed `checked` in `current`.
fn checked_now(current: &[Line<'_>], source: &str) -> bool {
    current
        .iter()
        .find(|line| line.source == source && line.check == paste::DUB)
        .is_some_and(|line| line.standing != crate::sources::trusts::TRUSTED)
}

/// What the outcome is, and why.
fn outcome_says(
    tally: &Tally,
    outcome: Outcome,
    source: &str,
    control_source: &str,
    day: &str,
) -> String {
    match outcome {
        Outcome::Renew => format!(
            "No fake among the {} dub pages {source} answered, every show was answered, and the \
             dub check convicted a copy in the positive control. The lines below renew {source}'s \
             dub trust and the order's, measured on {day}.",
            tally.pages
        ),
        Outcome::Revoke => format!(
            "{source} served its sub's audio as a dub on {} of {} dub pages. The date is not \
             renewed: the lines below make {source}'s dub checked, and the order's trust with it, \
             measured on {day}. The tests that pin either as trusted go red with them, and change \
             in the same commit.",
            tally.fakes, tally.pages
        ),
        Outcome::Withhold(Withheld::Incomplete) => format!(
            "{} of {} shows were not answered in full. Nothing to paste: run it again.",
            tally.unread, tally.shows
        ),
        Outcome::Withhold(Withheld::NoPages) => {
            format!("{source} answered no dub page the check could settle. Nothing to paste.")
        }
        Outcome::Withhold(Withheld::TooFewCompared) => format!(
            "The comparison decided {} of {source}'s dubs, fewer than the {MIN_COMPARED} a \
             renewal needs. Nothing to paste.",
            tally.compared_dubs
        ),
        Outcome::Withhold(Withheld::DetectorBroke) => format!(
            "The dub check passed {control_source}'s sub judged against itself as a dub: it no \
             longer convicts a copy. Nothing to paste until it does."
        ),
        Outcome::Withhold(Withheld::ControlUnproven) => {
            "No show of the positive control showed the dub check convicting a copy. Nothing to \
             paste."
                .to_string()
        }
    }
}

/// What became of the positive control, beyond a fake caught again.
fn control_says(control: &Controls, source: &str) -> Vec<String> {
    let mut said = Vec::new();
    let mut say = |n: usize, what: &str| {
        if n > 0 {
            said.push(format!("{n} of {source}'s fakes {what}"));
        }
    };
    say(
        control.fixed,
        "now pass, and the check convicts its sub judged against itself: the file was replaced.",
    );
    say(
        control.broke,
        "now pass, and so does its sub judged against itself: the check is broken.",
    );
    say(
        control.undecided,
        "now pass, and its sub judged against itself settled nothing.",
    );
    say(control.removed, "have no dub page any more.");
    say(
        control.declares,
        "now declare their tracks: the comparison does not decide them.",
    );
    say(control.not_run, "could not be read.");
    said
}

/// `lines` between a `begin` record naming `what` and `path`, and its
/// `end`.
fn block(out: &mut String, what: &str, path: &str, lines: &str) {
    let _ = write!(out, "begin\t{what}\t{path}\n{lines}end\t{what}\n");
}

/// The `requests` and `elapsed` records: what the run sent to the
/// sites and stream hosts, and to Kitsu, and how long it took.
#[must_use]
pub fn cost(sites: usize, kitsu: usize, elapsed: Duration) -> String {
    format!(
        "requests\tsites\t{sites}\nrequests\tkitsu\t{kitsu}\nelapsed\t{}s\n",
        elapsed.as_secs()
    )
}

#[cfg(test)]
#[path = "report_test.rs"]
mod tests;
