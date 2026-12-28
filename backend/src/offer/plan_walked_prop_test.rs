//! Which steps a play walks, and with what access to each source's
//! site, over every standing and ask.

use proptest::prelude::*;

use super::tests::{ask, show, views};
use super::*;
use crate::sources::registry::ORDER;

const NOW: u64 = 10_000_000;

proptest! {
    /// A play walks every step the plan asks, with its site open, and
    /// every step a source with a list of its own was skipped for as
    /// unusable, with its site closed, in the plan's order; no other.
    #[test]
    fn a_down_source_with_a_list_is_walked_closed_and_nothing_else_is_added(
        usable in proptest::collection::vec(any::<bool>(), ORDER.len()),
        not_there in proptest::collection::vec(any::<bool>(), ORDER.len()),
        episode in prop_oneof![
            (1u32..30).prop_map(|n| n.to_string()),
            (1u32..30).prop_map(|n| format!("{n}.5")),
        ],
        named in any::<bool>(),
    ) {
        let views: Vec<View> = views()
            .into_iter()
            .zip(usable.iter().zip(&not_there))
            .map(|(mut view, (usable, not_there))| {
                view.usable = *usable;
                view.notes.not_there_at = not_there.then_some(NOW - 5);
                view
            })
            .collect();
        let ask = EpisodeAsk {
            version: named.then(|| "uncensored".to_string()),
            ..ask(&episode)
        };
        let plan = plan(&ask, &show(), &views, NOW, Copies::FallBack);
        let walked: Vec<(Step, SiteAccess)> =
            plan.walked().map(|(step, site)| (*step, site)).collect();
        // Walked in the plan's order: each step once, after the one
        // walked before it.
        let mut from = 0;
        for (step, _) in &walked {
            let at = plan.steps[from..]
                .iter()
                .position(|s| s == step)
                .map(|i| from + i);
            prop_assert!(at.is_some(), "{:?} out of the plan's order", step);
            from = at.unwrap_or(from) + 1;
        }
        // Every step asked is walked with its site open.
        for step in plan.asked() {
            prop_assert!(walked.contains(&(*step, SiteAccess::Open)));
        }
        // Whatever else is walked is a source with a list of its own
        // that cannot be asked now, with its site closed, and every
        // such source is walked.
        for (step, site) in &walked {
            if step.skip.is_some() {
                prop_assert_eq!(*site, SiteAccess::Closed);
                prop_assert_eq!(step.skip, Some(Skip::Unusable));
                prop_assert_eq!(step.source.descriptor().addressing, Addressing::ByOwnListing);
            } else {
                prop_assert_eq!(*site, SiteAccess::Open);
            }
        }
        let closed = plan.steps.iter().filter(|step| {
            step.skip == Some(Skip::Unusable)
                && step.source.descriptor().addressing == Addressing::ByOwnListing
        });
        prop_assert_eq!(walked.len(), plan.asked().count() + closed.count());
    }
}

proptest! {
    /// The sources a plan skipped for a note of theirs are exactly
    /// those of its steps skipped because the episode is not there or
    /// their file of it is the wrong one, in the plan's order: a step
    /// asked, one the source cannot be put, and one that cannot be
    /// asked now add nothing.
    #[test]
    fn the_sources_skipped_for_a_note_are_those_not_there_or_known_bad(
        steps in proptest::collection::vec(
            (
                0..ORDER.len(),
                any::<bool>(),
                proptest::option::of(prop_oneof![
                    Just(Skip::CannotAddress),
                    Just(Skip::NotThere),
                    Just(Skip::KnownBad),
                    Just(Skip::Unusable),
                ]),
            ),
            0..8,
        ),
    ) {
        let plan = Plan {
            steps: steps
                .iter()
                .map(|(n, default, skip)| Step {
                    source: ORDER[*n],
                    which: if *default { Which::Default } else { Which::AsAsked },
                    skip: *skip,
                })
                .collect(),
        };
        let mut expected = Vec::new();
        for (n, _, skip) in &steps {
            if matches!(skip, Some(Skip::NotThere) | Some(Skip::KnownBad)) {
                expected.push(ORDER[*n]);
            }
        }
        prop_assert_eq!(plan.skipped_for_a_note(), expected);
    }
}
