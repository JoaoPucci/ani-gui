//! The lines a run writes, held to the three places as they are
//! committed: what renders the trusts declared now has to render each
//! place exactly as it stands.

use proptest::prelude::*;

use super::*;
use crate::sources::measure::tally::{Controls, Withheld};
use crate::sources::registry::{own_trusts, trust_lines};
use crate::sources::trusts::render;

const LISTING: &str = include_str!("../trusts.tsv");

/// A committed file, from the repository's root.
fn committed(path: &str) -> String {
    let root = concat!(env!("CARGO_MANIFEST_DIR"), "/..");
    std::fs::read_to_string(format!("{root}/{path}")).expect("committed")
}

/// The source asked first, and the order's check: the subject, chosen
/// by its place and not by its trust, so a revocation pasted in leaves
/// these cases standing.
fn subject() -> Subject<'static> {
    let id = crate::sources::registry::ORDER[0];
    Subject {
        source: id.label(),
        order: own_trusts()[0].0,
    }
}

const TALLY: Tally = Tally {
    shows: 20,
    unread: 0,
    pages: 18,
    fakes: 0,
    compared_dubs: 16,
    no_page: 2,
    compared: 38,
    lost: 1,
    control: Controls {
        caught: 6,
        removed: 0,
        declares: 0,
        fixed: 0,
        broke: 0,
        undecided: 0,
        not_run: 0,
    },
};

#[test]
fn the_listing_as_declared_now_renders_as_committed() {
    assert_eq!(render(&listing(&trust_lines(), &[])), LISTING);
}

#[test]
fn the_table_as_declared_now_is_the_one_in_the_docs() {
    let docs = committed("docs/sources.md");
    let table = table(&trust_lines());
    let fenced = format!("<!-- trusts:begin -->\n{table}<!-- trusts:end -->\n");
    assert!(docs.contains(&fenced), "docs/sources.md holds:\n{fenced}");
}

#[test]
fn each_declaration_as_declared_now_is_written_so_in_its_file() {
    for line in trust_lines() {
        let file = committed(&declared_in(&line));
        let declaration = declaration(&line);
        assert!(
            file.contains(&declaration),
            "{} holds:\n{declaration}",
            declared_in(&line)
        );
    }
}

#[test]
fn a_renewal_trusts_both_again_on_the_day_and_a_revocation_checks_both() {
    let subject = subject();
    let renewed = changes(Outcome::Renew, &TALLY, subject, "2027-02-20");
    let words: Vec<_> = renewed.iter().map(|e| e.line().fields()).collect();
    assert_eq!(
        words,
        vec![
            [
                subject.source,
                "dub_same_as_sub",
                "trusted",
                "measure-trusts",
                "0 of 18 dub pages fake",
                "2027-02-20",
            ],
            [
                "registry",
                subject.order,
                "trusted",
                "measure-trusts",
                "wrong file by length 1 of 38; fake dub 0 of 18",
                "2027-02-20",
            ],
        ]
    );
    let caught = Tally { fakes: 2, ..TALLY };
    let revoked = changes(Outcome::Revoke, &caught, subject, "2027-02-20");
    let standing: Vec<_> = revoked.iter().map(|e| e.standing).collect();
    assert_eq!(standing, vec!["checked", "checked"]);
    assert_eq!(revoked[0].sample, "2 of 18 dub pages fake");
    for withheld in [
        Withheld::Incomplete,
        Withheld::NoPages,
        Withheld::DetectorBroke,
        Withheld::ControlUnproven,
    ] {
        assert!(changes(Outcome::Withhold(withheld), &TALLY, subject, "2027-02-20").is_empty());
    }
}

#[test]
fn a_change_is_written_over_its_own_line_in_place() {
    let current = trust_lines();
    let renewed = changes(Outcome::Renew, &TALLY, subject(), "2027-02-20");
    let written = listing(&current, &renewed);
    assert_eq!(written.len(), current.len());
    for (now, then) in written.iter().zip(&current) {
        assert_eq!((now.source, now.check), (then.source, then.check));
        let change = renewed
            .iter()
            .find(|e| e.source == then.source && e.check == then.check);
        assert_eq!(*now, change.map_or(*then, Entry::line));
    }
    let moved = written
        .iter()
        .filter(|line| line.measured_on == "2027-02-20");
    assert_eq!(moved.count(), 2, "both lines exist to be written over");
}

#[test]
fn a_declaration_is_a_field_of_a_sources_trusts_or_the_registrys_static() {
    let renewed = changes(Outcome::Revoke, &TALLY, subject(), "2027-02-20");
    let field = declaration(&renewed[0].line());
    assert_eq!(
        field,
        "    dub_same_as_sub: Trust::Checked {\n        because: Evidence {\n            \
         study: \"measure-trusts\",\n            sample: \"0 of 18 dub pages fake\",\n            \
         measured_on: \"2027-02-20\",\n        },\n    },\n"
    );
    assert_eq!(
        declared_in(&renewed[0].line()),
        format!("backend/src/sources/{}/trusts.rs", subject().source)
    );
    let item = declaration(&renewed[1].line());
    assert!(item.starts_with(&format!(
        "pub static {}: Trust = Trust::Checked {{\n    because: Evidence {{\n",
        subject().order.to_uppercase()
    )));
    assert!(item.ends_with("\n    },\n};\n"));
    assert_eq!(
        declared_in(&renewed[1].line()),
        "backend/src/sources/registry/trusts.rs"
    );
}

fn tallies() -> impl Strategy<Value = Tally> {
    (0usize..40, 0usize..40, 0usize..80, 0usize..80).prop_map(|(pages, fakes, compared, lost)| {
        Tally {
            pages,
            fakes: fakes.min(pages),
            compared_dubs: pages,
            compared,
            lost: lost.min(compared),
            ..TALLY
        }
    })
}

fn days() -> impl Strategy<Value = String> {
    (2000u32..2100, 1u32..=12, 1u32..=28).prop_map(|(y, m, d)| format!("{y}-{m:02}-{d:02}"))
}

proptest! {
    /// Whatever a run found, what it writes is a well-formed line of
    /// the listing, written over its own line and no other.
    #[test]
    fn what_a_run_writes_is_well_formed_and_in_place(
        tally in tallies(),
        revoke in any::<bool>(),
        day in days(),
    ) {
        let outcome = if revoke { Outcome::Revoke } else { Outcome::Renew };
        let written = changes(outcome, &tally, subject(), &day);
        let current = trust_lines();
        let listed = listing(&current, &written);
        prop_assert!(listed.iter().all(Line::well_formed));
        let differ = listed.iter().zip(&current).filter(|(a, b)| a != b).count();
        prop_assert!(differ <= 2);
        for entry in &written {
            prop_assert_eq!(listed.iter().filter(|l| **l == entry.line()).count(), 1);
            let sample = format!("sample: \"{}\",", entry.sample);
            let written = declaration(&entry.line()).contains(&sample);
            prop_assert!(written, "the declaration carries the sample");
        }
    }
}
