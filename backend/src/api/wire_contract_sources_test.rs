//! The video sources' share of the wire contract (`api::sources`): the
//! Settings list and "Check now", and what Diagnostics is told. Split
//! from `wire_contract_test.rs` like the routes are from `api/mod.rs`.

use serde_json::{json, Map, Value};

use super::{request, response, some};
use crate::api::sources::{
    CheckAnswer, CheckBody, SelfCheckRow, SourceDiagnostics, SourceLine, SourceRow,
    SourcesDiagnostics, SourcesList, TrustRow,
};
use crate::sources::counts::LengthCounts;
use crate::sources::dub::install::Hit;
use crate::sources::unasked::{Unasked, Why};
use crate::sources::verdicts::{CardCounts, DubCounts};

/// A source's row in the Settings list: down, with every field set,
/// or up and never down, with every field that can be left out left
/// out.
fn source_row(full: bool) -> SourceRow {
    let another = || {
        if full {
            vec!["another".into()]
        } else {
            Vec::new()
        }
    };
    SourceRow {
        id: "a-source".into(),
        name: "a-source".into(),
        on: !full,
        locked: full,
        usable_here: true,
        reachable: !full,
        since: some(full, 1_765_000_000),
        strikes: u32::from(full),
        next_trial_at: some(full, 1_765_000_060),
        health_stamp: 1_765_000_000_000,
        sites: vec!["a-source.invalid".into()],
        servers_of: another(),
        line: source_line(full),
        still_served_by: another(),
    }
}

fn source_line(full: bool) -> SourceLine {
    SourceLine {
        key: "settings_sources_line_same".into(),
        about: some(full, "another".into()),
    }
}

/// A trusted line with its expiry, or a checked one with none.
fn trust_row(full: bool) -> TrustRow {
    TrustRow {
        check: "dub_same_as_sub".into(),
        standing: if full { "trusted" } else { "checked" }.into(),
        study: "a-study".into(),
        sample: "0 of 10".into(),
        measured_on: "2026-12-06".into(),
        good_through: some(full, "2027-03-06".into()),
        days_left: some(full, -1),
        expired: full,
    }
}

fn hit() -> Hit {
    Hit {
        at: 1_765_000_000,
        kitsu_id: "1".into(),
        title: "A Show".into(),
        episode: "3".into(),
    }
}

fn self_check(full: bool) -> SelfCheckRow {
    SelfCheckRow {
        seen: 21,
        sampled: 2,
        clean: 1,
        unknown: 0,
        hits: if full { vec![hit()] } else { Vec::new() },
        full_check_since: some(full, 0),
        rechecking: some(full, 7),
    }
}

const DUB: DubCounts = DubCounts {
    tracks_with_dub: 1,
    tracks_no_dub: 2,
    real: 3,
    same_as_sub: 4,
    unknown: 5,
    on_trust: 6,
};

const LENGTH: LengthCounts = LengthCounts {
    near: 1,
    far_confirmed: 2,
    far_lost: 3,
    far_alone: 4,
    no_kitsu_length: 5,
};

const CARDS: CardCounts = CardCounts {
    yes: 1,
    no: 2,
    not_known: 3,
};

fn source_diagnostics(full: bool) -> SourceDiagnostics {
    SourceDiagnostics {
        id: "a-source".into(),
        name: "a-source".into(),
        on: true,
        usable_here: !full,
        reachable: !full,
        since: some(full, 1_765_000_000),
        strikes: u32::from(full),
        next_trial_at: some(full, 1_765_000_060),
        by_number: full,
        trusts: vec![trust_row(full)],
        dub: DUB,
        length: LENGTH,
        cards: CARDS,
        self_check: some(full, self_check(true)),
    }
}

fn unasked(full: bool) -> Unasked {
    Unasked {
        kitsu_id: "1".into(),
        title: "A Show".into(),
        why: if full {
            Why::OutsideShare
        } else {
            Why::NoNumber
        },
        episode: some(full, 14),
        at: 1_765_000_000,
    }
}

pub(super) fn responses(out: &mut Map<String, Value>) {
    let mut put = |name: &str, v: Value| {
        out.insert(name.to_owned(), v);
    };
    put(
        "SourcesList",
        response(
            &SourcesList {
                sources: vec![source_row(true)],
            },
            &SourcesList {
                sources: Vec::new(),
            },
        ),
    );
    put(
        "SourceCheckAnswer",
        response(
            &CheckAnswer {
                sources: vec![source_row(true)],
                checked: true,
            },
            &CheckAnswer {
                sources: Vec::new(),
                checked: false,
            },
        ),
    );
    put("SourceRow", response(&source_row(true), &source_row(false)));
    put(
        "SourceLine",
        response(&source_line(true), &source_line(false)),
    );
    put(
        "SourcesDiagnostics",
        response(
            &SourcesDiagnostics {
                sources: vec![source_diagnostics(true)],
                order: vec![trust_row(true)],
                self_check_readable: true,
                recheck_of: 20,
                unasked: vec![unasked(true)],
            },
            &SourcesDiagnostics {
                sources: Vec::new(),
                order: Vec::new(),
                self_check_readable: false,
                recheck_of: 20,
                unasked: Vec::new(),
            },
        ),
    );
    put(
        "SourceDiagnostics",
        response(&source_diagnostics(true), &source_diagnostics(false)),
    );
    put("TrustRow", response(&trust_row(true), &trust_row(false)));
    put(
        "SelfCheckRow",
        response(&self_check(true), &self_check(false)),
    );
    put("SelfCheckHit", response(&hit(), &hit()));
    put("Unasked", response(&unasked(true), &unasked(false)));
    put("DubCounts", response(&DUB, &DubCounts::default()));
    put("LengthCounts", response(&LENGTH, &LengthCounts::default()));
    put("CardCounts", response(&CARDS, &CardCounts::default()));
}

pub(super) fn requests(out: &mut Map<String, Value>) {
    out.insert(
        "SourceCheckBody".into(),
        request::<CheckBody>(&json!({ "source": "a-source" })),
    );
}

pub(super) fn enums(out: &mut Map<String, Value>) {
    out.insert(
        "UnaskedWhy".into(),
        super::names(&units!(Why: NoNumber, Unexplained, OutsideShare)),
    );
}
