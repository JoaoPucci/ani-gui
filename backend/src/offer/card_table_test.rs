//! A card's verdict over every list of what up to three sources said,
//! in every order: the 156 lists of 0 to 3 of the five answers, each
//! held to a table written from the module's words.
//!
//! The table reads only how many sources gave each answer, so a list
//! and every reordering of it land on the same row: the verdict does
//! not depend on the sources' order. Three is the number of sources
//! there are today; the property tests sample longer lists.

use super::*;

const ALL: [Said; 5] = [
    Said::Yes,
    Said::No,
    Said::NotKnown,
    Said::Unreached,
    Said::Unasked,
];

/// How many sources gave each answer.
#[derive(Debug, Clone, Copy, Default)]
struct Counts {
    yes: usize,
    no: usize,
    not_known: usize,
    unreached: usize,
    unasked: usize,
}

impl Counts {
    fn of(said: &[Said]) -> Self {
        let mut c = Self::default();
        for s in said {
            match s {
                Said::Yes => c.yes += 1,
                Said::No => c.no += 1,
                Said::NotKnown => c.not_known += 1,
                Said::Unreached => c.unreached += 1,
                Said::Unasked => c.unasked += 1,
            }
        }
        c
    }

    fn total(self) -> usize {
        self.yes + self.no + self.not_known + self.unreached + self.unasked
    }
}

/// The table, row by row from the module's words, first match wins:
/// - a yes from any source plays;
/// - every source said, definitely, no (and at least one did);
/// - one was asked and could not be reached, and every other one could
///   not be asked or could not be reached either;
/// - anything else is not known, a list of no sources among them.
fn reference(c: Counts) -> Verdict {
    if c.yes > 0 {
        Verdict::Yes
    } else if c.total() > 0 && c.no == c.total() {
        Verdict::No
    } else if c.unreached > 0 && c.unreached + c.unasked == c.total() {
        Verdict::Unreached
    } else {
        Verdict::NotKnown
    }
}

/// Every list of up to `max` answers, in every order.
fn every(max: usize) -> Vec<Vec<Said>> {
    let mut out = vec![Vec::new()];
    let mut last = vec![Vec::new()];
    for _ in 0..max {
        last = last
            .iter()
            .flat_map(|list: &Vec<Said>| {
                ALL.iter().map(move |s| {
                    let mut next = list.clone();
                    next.push(*s);
                    next
                })
            })
            .collect();
        out.extend(last.iter().cloned());
    }
    out
}

#[test]
fn every_list_of_up_to_three_answers_is_judged_as_the_table_says() {
    let all = every(3);
    assert_eq!(all.len(), 1 + 5 + 25 + 125);
    let differing: Vec<_> = all
        .iter()
        .map(|said| (said, verdict(said), reference(Counts::of(said))))
        .filter(|(_, got, want)| got != want)
        .collect();
    assert!(differing.is_empty(), "differ from the table: {differing:?}");
}

#[test]
fn every_verdict_is_reached() {
    let reached: Vec<Verdict> = every(3).iter().map(|said| verdict(said)).collect();
    for v in [
        Verdict::Yes,
        Verdict::No,
        Verdict::NotKnown,
        Verdict::Unreached,
    ] {
        assert!(reached.contains(&v), "{v:?} is never reached");
    }
}

#[test]
fn no_source_at_all_is_not_known() {
    // No source said anything: not a no from all of them, and not out
    // of reach.
    assert_eq!(verdict(&[]), Verdict::NotKnown);
}
