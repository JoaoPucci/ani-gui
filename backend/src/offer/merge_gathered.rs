//! What the sources' views come to over a whole show: its runs of
//! episodes, its extras, and whether an answer that offers nothing is
//! a verdict.

use std::cmp::Ordering;
use std::collections::BTreeSet;

use super::class::{Class, United};
use super::facts::Facts;
use super::told::Unsettled;
use super::view::{SourceView, Standing};
use crate::offer::resume::Span;

/// `labels`, each once, in the order of their numbers. A label that
/// names no number keeps its place after those that do.
pub(super) fn ordered<'a>(labels: impl IntoIterator<Item = &'a String>) -> Vec<String> {
    let mut once: Vec<&String> = Vec::new();
    for label in labels {
        if !once.contains(&label) {
            once.push(label);
        }
    }
    let number = |label: &String| label.trim().parse::<f64>().ok().filter(|n| n.is_finite());
    once.sort_by(|a, b| {
        match (number(a), number(b)) {
            (Some(x), Some(y)) => x.total_cmp(&y),
            (Some(_), None) => Ordering::Less,
            (None, Some(_)) => Ordering::Greater,
            (None, None) => Ordering::Equal,
        }
        // Two labels of one number are told apart by their text,
        // so the order the sources came in decides nothing.
        .then_with(|| a.cmp(b))
    });
    once.into_iter().cloned().collect()
}

impl United<'_> {
    /// The whole episodes from 1 to `upto`, cut into runs of one
    /// class. What an episode comes to changes only after a source's
    /// reach and around an episode a source lacks, so those are the
    /// only places a run can end, however long the show.
    pub(super) fn runs(&self, upto: u32) -> Vec<(Span, Class)> {
        let mut ends: BTreeSet<u32> = BTreeSet::from([upto]);
        for held in self.views.iter().filter_map(|view| view.facts.held()) {
            ends.extend(held.reach);
            for absent in &held.absent {
                ends.insert(*absent);
                ends.extend(absent.checked_sub(1));
            }
        }
        let mut runs: Vec<(Span, Class)> = Vec::new();
        let mut from = 1;
        for to in ends.into_iter().filter(|end| (1..=upto).contains(end)) {
            let class = self.class(|held| held.holds(to));
            match runs.last_mut() {
                Some((span, last)) if *last == class => span.to = to,
                _ => runs.push((Span { from, to }, class)),
            }
            // The last run may end at the largest number there is.
            from = to.saturating_add(1);
        }
        runs
    }

    /// The extras a source that can be asked lists, in the order of
    /// their numbers, each once. A label that names no number keeps
    /// its place after those that do.
    pub(super) fn extras(&self) -> Vec<String> {
        ordered(self.held(Standing::Usable).flat_map(|held| &held.extras))
    }

    /// Why an answer that offers nothing is no verdict, or `None`
    /// when it is one: every source denied the show, each on an
    /// answer of its own.
    pub(super) fn unsettled(&self) -> Option<Unsettled> {
        let denied = !self.views.is_empty() && self.views.iter().all(SourceView::denies);
        if !denied {
            return Some(Unsettled::Unanswered);
        }
        self.views
            .iter()
            .any(|view| view.facts == Facts::NothingNamed)
            .then_some(Unsettled::Refused)
    }
}
