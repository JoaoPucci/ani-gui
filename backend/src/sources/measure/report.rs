//! What a run prints. Pure.
//!
//! Every line is a record of tab-separated fields whose first field
//! says what it is, so the output can be read by a person and cut by a
//! script alike:
//!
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
use super::tally::{outcome, tally, Controls, Outcome, Tally, Withheld};
use crate::sources::trusts::{render, Line};

/// Where the listing is, from the repository's root.
pub const LISTING: &str = "backend/src/sources/trusts.tsv";

/// Where the table is, from the repository's root.
pub const TABLE: &str = "docs/sources.md";

/// The `show` record of `measured`.
#[must_use]
pub fn show(measured: &Measured) -> String {
    todo!()
}

fn length(length: Length) -> &'static str {
    todo!()
}

fn dub(dub: Dub) -> &'static str {
    todo!()
}

fn control(control: Control) -> &'static str {
    todo!()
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
    for sentence in says(&tally, outcome, subject, control_source, current, day) {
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
    todo!()
}

fn outcome_word(outcome: Outcome) -> &'static str {
    todo!()
}

/// The sentences for the person running it: what the outcome is and
/// why, what became of the positive control, and what to weigh.
fn says(
    tally: &Tally,
    outcome: Outcome,
    subject: Subject<'_>,
    control_source: &str,
    current: &[Line<'_>],
    day: &str,
) -> Vec<String> {
    let source = subject.source;
    let mut said = vec![match outcome {
        Outcome::Renew => format!(
            "No fake among the {} dub pages {source} answered, every show was answered, and the \
             dub check convicted a copy in the positive control. The lines below renew {source}'s \
             dub trust and the order's, measured on {day}.",
            tally.pages
        ),
        Outcome::Revoke => format!(
            "{source} served its sub's audio as a dub on {} of {} dub pages. The date is not \
             renewed: the lines below make {source}'s dub checked, and the order's trust with it, \
             measured on {day}.",
            tally.fakes, tally.pages
        ),
        Outcome::Withhold(Withheld::Incomplete) => format!(
            "{} of {} shows were not answered in full. Nothing to paste: run it again.",
            tally.unread, tally.shows
        ),
        Outcome::Withhold(Withheld::NoPages) => {
            format!("{source} answered no dub page the check could settle. Nothing to paste.")
        }
        Outcome::Withhold(Withheld::DetectorBroke) => format!(
            "The dub check passed {control_source}'s sub judged against itself as a dub: it no \
             longer convicts a copy. Nothing to paste until it does."
        ),
        Outcome::Withhold(Withheld::ControlUnproven) => format!(
            "No show of the positive control showed the dub check convicting a copy. Nothing to \
             paste."
        ),
    }];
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
    if outcome == Outcome::Renew {
        let checked_now = current
            .iter()
            .find(|line| line.source == source && line.check == paste::DUB)
            .is_some_and(|line| line.standing != crate::sources::trusts::TRUSTED);
        if checked_now {
            said.push(format!(
                "{source}'s dub is checked now: pasting these lines trusts it again."
            ));
        }
    }
    said
}

/// What became of the positive control, beyond a fake caught again.
fn control_says(control: &Controls, source: &str) -> Vec<String> {
    todo!()
}

/// `lines` between a `begin` record naming `what` and `path`, and its
/// `end`.
fn block(out: &mut String, what: &str, path: &str, lines: &str) {
    todo!()
}

/// The `requests` and `elapsed` records: what the run sent to the
/// sites and stream hosts, and to Kitsu, and how long it took.
#[must_use]
pub fn cost(sites: usize, kitsu: usize, elapsed: Duration) -> String {
    todo!()
}

#[cfg(test)]
#[path = "report_test.rs"]
mod tests;
