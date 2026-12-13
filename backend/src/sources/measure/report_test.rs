//! What a run prints: its records, and the lines to paste exactly as
//! the paste module writes them.

use proptest::prelude::*;

use super::*;
use crate::sources::registry::{own_trusts, trust_lines};

/// The first source whose dub is trusted, and the order's check.
fn subject() -> Subject<'static> {
    let id = crate::sources::registry::ORDER
        .iter()
        .find(|id| id.descriptor().trusts.dub_same_as_sub.is_trusted())
        .expect("a source whose dub is trusted");
    Subject {
        source: id.label(),
        order: own_trusts()[0].0,
    }
}

const CONTROL: &str = "the-control";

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

/// A block of the output: what it is, where it goes, and its lines.
type Block = (String, String, String);

/// The records of `out` outside its blocks, and the blocks by what
/// they are and where they go. Fails on a line that is neither.
fn parsed(out: &str) -> (Vec<Vec<&str>>, Vec<Block>) {
    let mut records = Vec::new();
    let mut blocks = Vec::new();
    let mut lines = out.lines();
    while let Some(line) = lines.next() {
        let fields: Vec<&str> = line.split('\t').collect();
        if fields[0] == "begin" {
            let (what, path) = (fields[1], fields[2]);
            let mut body = String::new();
            for inner in lines.by_ref() {
                if inner == format!("end\t{what}") {
                    break;
                }
                body.push_str(inner);
                body.push('\n');
            }
            blocks.push((what.to_string(), path.to_string(), body));
            continue;
        }
        assert!(
            ["count", "control", "outcome", "say"].contains(&fields[0]),
            "{line}"
        );
        records.push(fields);
    }
    (records, blocks)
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

#[test]
fn a_renewal_prints_its_counts_and_every_place_to_paste() {
    let measured = [
        shown(Dub::Real, Length::Near, Some(Control::Caught)),
        shown(Dub::DeclaresDub, Length::Near, None),
    ];
    let current = trust_lines();
    let out = report(&measured, subject(), CONTROL, &current, "2027-02-20");
    let (records, blocks) = parsed(&out);
    let head: Vec<String> = records.iter().take(15).map(|r| r.join("\t")).collect();
    assert_eq!(
        head,
        [
            "count\tshows\t2",
            "count\tunread\t0",
            "count\tdub_pages\t2",
            "count\tfakes\t0",
            "count\tno_dub_page\t0",
            "count\tlengths_compared\t4",
            "count\tlengths_lost\t0",
            "control\tcaught\t1",
            "control\tremoved\t0",
            "control\tdeclares\t0",
            "control\tfixed\t0",
            "control\tbroke\t0",
            "control\tundecided\t0",
            "control\tnot_run\t0",
            "outcome\trenew",
        ]
    );
    let changes = paste::changes(Outcome::Renew, &tally(&measured), subject(), "2027-02-20");
    let listed = paste::listing(&current, &changes);
    let mut expected = vec![
        ("listing".to_string(), LISTING.to_string(), render(&listed)),
        (
            "table".to_string(),
            TABLE.to_string(),
            paste::table(&listed),
        ),
    ];
    for entry in &changes {
        let line = entry.line();
        expected.push((
            "declaration".into(),
            paste::declared_in(&line),
            paste::declaration(&line),
        ));
    }
    assert_eq!(blocks, expected);
}

#[test]
fn a_fake_on_the_subject_is_said_and_written_as_checked() {
    let measured = [shown(Dub::Fake, Length::Near, Some(Control::Caught))];
    let out = report(&measured, subject(), CONTROL, &trust_lines(), "2027-02-20");
    let source = subject().source;
    assert!(out.contains("outcome\trevoke\n"));
    assert!(out.contains(&format!(
        "say\t{source} served its sub's audio as a dub on 1 of 1 dub pages. The date is not \
         renewed: the lines below make {source}'s dub checked, and the order's trust with it, \
         measured on 2027-02-20.\n"
    )));
    assert!(out.contains("    dub_same_as_sub: Trust::Checked {\n"));
}

#[test]
fn a_withheld_run_says_why_and_prints_nothing_to_paste() {
    let cases = [
        (
            vec![
                Measured::unread(1, "A", true),
                shown(Dub::Real, Length::Near, Some(Control::Caught)),
            ],
            "outcome\twithhold\tincomplete",
            "say\t1 of 2 shows were not answered in full. Nothing to paste: run it again.",
        ),
        (
            vec![shown(Dub::Real, Length::Near, Some(Control::Broke))],
            "outcome\twithhold\tdetector_broke",
            "say\t1 of the-control's fakes now pass, and so does its sub judged against itself: \
             the check is broken.",
        ),
        (
            vec![shown(Dub::Real, Length::Near, Some(Control::Fixed))],
            "outcome\trenew",
            "say\t1 of the-control's fakes now pass, and the check convicts its sub judged \
             against itself: the file was replaced.",
        ),
        (
            vec![shown(Dub::Real, Length::Near, Some(Control::Removed))],
            "outcome\twithhold\tcontrol_unproven",
            "say\t1 of the-control's fakes have no dub page any more.",
        ),
        (
            vec![shown(Dub::NoPage, Length::Near, Some(Control::Caught))],
            "outcome\twithhold\tno_dub_pages",
            "say",
        ),
    ];
    for (measured, outcome, said) in cases {
        let out = report(&measured, subject(), CONTROL, &trust_lines(), "2027-02-20");
        assert!(out.lines().any(|l| l == outcome), "{out}");
        assert!(out.lines().any(|l| l.starts_with(said)), "{said}\n{out}");
        let (_, blocks) = parsed(&out);
        assert_eq!(
            blocks.is_empty(),
            outcome.starts_with("outcome\twithhold"),
            "{out}"
        );
    }
}

#[test]
fn a_wrong_file_by_length_is_weighed_against_what_the_order_was_granted_on() {
    let measured = [shown(Dub::Real, Length::FarLost, Some(Control::Caught))];
    let current = trust_lines();
    let granted = current
        .iter()
        .find(|line| line.check == subject().order)
        .expect("the order's trust")
        .sample;
    let out = report(&measured, subject(), CONTROL, &current, "2027-02-20");
    assert!(out.contains(&format!(
        "say\t1 of the 2 files held to Kitsu's length were the wrong file by the-control's \
         file. The order's trust was granted on: {granted}.\n"
    )));
}

#[test]
fn renewing_a_dub_checked_now_says_so() {
    let checked: Vec<_> = trust_lines()
        .into_iter()
        .map(|line| {
            if line.source == subject().source && line.check == paste::DUB {
                Line {
                    standing: crate::sources::trusts::CHECKED,
                    ..line
                }
            } else {
                line
            }
        })
        .collect();
    let measured = [shown(Dub::Real, Length::Near, Some(Control::Caught))];
    let out = report(&measured, subject(), CONTROL, &checked, "2027-02-20");
    assert!(out.contains(&format!(
        "say\t{}'s dub is checked now: pasting these lines trusts it again.\n",
        subject().source
    )));
    let out = report(&measured, subject(), CONTROL, &trust_lines(), "2027-02-20");
    assert!(!out.contains("checked now"));
}

#[test]
fn the_cost_is_two_counts_and_the_seconds() {
    assert_eq!(
        cost(424, 40, Duration::from_millis(1_381_900)),
        "requests\tsites\t424\nrequests\tkitsu\t40\nelapsed\t1381s\n"
    );
}

fn measured() -> impl Strategy<Value = Vec<Measured>> {
    let dubs = prop_oneof![
        Just(Dub::NoPage),
        Just(Dub::Unread),
        Just(Dub::Fake),
        Just(Dub::DeclaresNone),
        Just(Dub::DeclaresDub),
        Just(Dub::Real),
        Just(Dub::Unsettled),
    ];
    let lengths = prop_oneof![
        Just(Length::NoFile),
        Just(Length::NotRead),
        Just(Length::Near),
        Just(Length::FarLost),
    ];
    let controls = proptest::option::of(prop_oneof![
        Just(Control::Caught),
        Just(Control::Fixed),
        Just(Control::Broke),
        Just(Control::NotRun),
    ]);
    proptest::collection::vec(
        (any::<bool>(), dubs, lengths, controls).prop_map(
            |(kitsu_read, dub, sub_length, control)| Measured {
                kitsu_read,
                ..shown(dub, sub_length, control)
            },
        ),
        0..25,
    )
}

proptest! {
    /// Whatever a run found, its output is records and blocks, says
    /// one outcome, and pastes exactly when it renews or revokes.
    #[test]
    fn the_output_is_records_and_blocks(measured in measured()) {
        let out = report(&measured, subject(), CONTROL, &trust_lines(), "2027-02-20");
        let (records, blocks) = parsed(&out);
        let outcomes = records.iter().filter(|r| r[0] == "outcome").count();
        prop_assert_eq!(outcomes, 1);
        let pastes = matches!(outcome(&tally(&measured)), Outcome::Renew | Outcome::Revoke);
        prop_assert_eq!(blocks.len(), if pastes { 4 } else { 0 });
        prop_assert!(records.iter().all(|r| r.iter().all(|f| !f.contains('\n'))));
    }
}
