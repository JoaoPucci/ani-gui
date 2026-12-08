//! Property coverage for the plan of one play.

use proptest::prelude::*;

use super::tests::{ask, show, views};
use super::*;
use crate::sources::registry::ORDER;
use crate::sources::Filing;

const NOW: u64 = 10_000_000;

fn episode() -> impl Strategy<Value = String> {
    prop_oneof![
        (1u32..30).prop_map(|n| n.to_string()),
        (1u32..30, 1u32..10).prop_map(|(n, t)| format!("{n}.{t}")),
        Just("0".to_string()),
    ]
}

/// The sources' views with each one's standing and notes drawn.
fn drawn() -> impl Strategy<Value = Vec<View>> {
    proptest::collection::vec(
        (
            any::<bool>(),
            proptest::option::of(0u64..8_000),
            proptest::option::of(0u64..4_000_000),
        ),
        ORDER.len(),
    )
    .prop_map(|drawn| {
        views()
            .into_iter()
            .zip(drawn)
            .map(|(mut view, (usable, not_there_ago, bad_ago))| {
                view.usable = usable;
                view.notes.not_there_at = not_there_ago.map(|ago| NOW - ago);
                view.notes.bad_at = bad_ago.map(|ago| NOW - ago);
                view
            })
            .collect()
    })
}

fn the_show() -> impl Strategy<Value = ShowQuery> {
    (any::<bool>(), proptest::option::of(1u32..30)).prop_map(|(numbered, count)| ShowQuery {
        mal_id: numbered.then_some(99),
        filing: if numbered {
            Filing::Alone
        } else {
            Filing::NoEntry
        },
        episode_count: count,
        ..show()
    })
}

fn copies() -> impl Strategy<Value = Copies> {
    prop_oneof![Just(Copies::FallBack), Just(Copies::KeepNamed)]
}

proptest! {
    /// A source that cannot be asked now is never asked; nor is one
    /// whose note under an hour old says it does not have the episode,
    /// nor one whose file is known to be the wrong one.
    #[test]
    fn nothing_skippable_is_asked(
        episode in episode(),
        named in any::<bool>(),
        show in the_show(),
        views in drawn(),
        copies in copies(),
    ) {
        let ask = EpisodeAsk {
            version: named.then(|| "Uncensored".to_string()),
            ..ask(&episode)
        };
        let plan = plan(&ask, &show, &views, NOW, copies);
        for step in plan.asked() {
            let view = views.iter().find(|v| v.id == step.source).expect("a view");
            prop_assert!(view.usable, "{:?}", step);
            if step.which == Which::Default || ask.version.is_none() {
                prop_assert!(!view.notes.not_there(NOW), "{:?}", step);
                prop_assert!(!view.notes.bad(NOW), "{:?}", step);
            }
        }
    }

    /// A source asked by number is asked only for a whole episode,
    /// within the catalogue's count, in the numbered copy, of a show
    /// it can be put; and within each copy, sources are asked in the
    /// registry's order, each once.
    #[test]
    fn a_source_asked_by_number_is_asked_only_what_it_can_play(
        episode in episode(),
        named in any::<bool>(),
        show in the_show(),
        views in drawn(),
        copies in copies(),
    ) {
        let ask = EpisodeAsk {
            version: named.then(|| "Uncensored".to_string()),
            ..ask(&episode)
        };
        let plan = plan(&ask, &show, &views, NOW, copies);
        for which in [Which::AsAsked, Which::Default] {
            let order: Vec<usize> = plan
                .asked()
                .filter(|s| s.which == which)
                .map(|s| s.source.position())
                .collect();
            prop_assert!(order.windows(2).all(|w| w[0] < w[1]), "{:?}", order);
        }
        for step in plan.asked() {
            if step.source.descriptor().addressing == Addressing::ByTrackerNumber {
                let number = ask.number();
                prop_assert!(number.is_some());
                prop_assert!(show.mal_id.is_some());
                prop_assert!(show.episode_count.is_none_or(|c| number.is_some_and(|n| n <= c)));
                prop_assert!(step.which == Which::Default || ask.version.is_none());
            }
        }
    }

    /// No source with a list of its own is asked before a source asked
    /// by number that is asked for the same copy: nothing a source
    /// asked by number can play waits on one with a list.
    #[test]
    fn a_list_never_goes_first(
        episode in episode(),
        show in the_show(),
        views in drawn(),
    ) {
        let plan = plan(&ask(&episode), &show, &views, NOW, Copies::FallBack);
        let mut seen_listing = false;
        for step in plan.asked() {
            let by_number = step.source.descriptor().addressing == Addressing::ByTrackerNumber;
            prop_assert!(!(by_number && seen_listing), "{:?}", plan);
            seen_listing |= !by_number;
        }
    }

    /// Unusable is said only of a source that could have been put the
    /// ask, and had nothing noted that keeps it from it.
    #[test]
    fn unusable_is_said_only_where_it_mattered(
        episode in episode(),
        show in the_show(),
        views in drawn(),
    ) {
        let plan = plan(&ask(&episode), &show, &views, NOW, Copies::FallBack);
        prop_assert_eq!(
            plan.skipped_unusable(),
            plan.steps.iter().any(|s| s.skip == Some(Skip::Unusable))
        );
        for step in &plan.steps {
            let view = views.iter().find(|v| v.id == step.source).expect("a view");
            if step.skip == Some(Skip::Unusable) {
                prop_assert!(!view.usable);
                prop_assert!(!view.notes.not_there(NOW));
                prop_assert!(!view.notes.bad(NOW));
            }
        }
    }
}
