//! Property coverage for the plan of one play.

use proptest::prelude::*;

use super::tests::{ask, show, views};
use super::*;
use crate::sources::registry::ORDER;
use crate::sources::{CopyServed, Filing};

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
    prop_oneof![
        Just(Copies::FallBack),
        Just(Copies::KeepNamed),
        Just(Copies::KeepNumbered)
    ]
}

/// A step's copy and whether it asks for a copy the ask names: only a
/// step asking as asked can.
fn step_asking() -> impl Strategy<Value = (Which, bool)> {
    prop_oneof![
        Just((Which::AsAsked, true)),
        Just((Which::AsAsked, false)),
        Just((Which::Default, false)),
    ]
}

fn copy_served() -> impl Strategy<Value = CopyServed> {
    prop_oneof![
        Just(CopyServed::Named),
        Just(CopyServed::Numbered),
        Just(CopyServed::Other),
    ]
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

fn addressing() -> impl Strategy<Value = crate::sources::Addressing> {
    prop_oneof![
        Just(crate::sources::Addressing::ByTrackerNumber),
        Just(crate::sources::Addressing::ByOwnListing),
    ]
}

proptest! {
    /// A source asked by number has its six seconds, heard or not; one
    /// with a list of its own has twenty, and a first answer due in
    /// five only when it was not heard this launch or is due a trial.
    #[test]
    fn a_budget_is_set_by_how_a_source_is_asked(
        addressing in addressing(),
        heard in any::<bool>(),
        trial_due in any::<bool>(),
    ) {
        let budget = budget(addressing, heard, trial_due);
        match addressing {
            crate::sources::Addressing::ByTrackerNumber => {
                prop_assert_eq!(budget.total, BY_NUMBER);
                prop_assert_eq!(budget.first_answer, None);
            }
            crate::sources::Addressing::ByOwnListing => {
                prop_assert_eq!(budget.total, BY_LISTING);
                prop_assert_eq!(budget.first_answer.is_some(), !heard || trial_due);
            }
        }
        prop_assert!(budget.first_answer.is_none_or(|first| first < budget.total));
    }

    /// A range keeps the copy its first episode was served in: the copy
    /// named, kept, when that is what served; otherwise the numbered
    /// copy, with no copy named and served in no other, for every
    /// episode after.
    #[test]
    fn a_range_keeps_the_copy_its_first_episode_was_served_in(
        named in prop::option::of("[a-z]{1,10}"),
        first in prop_oneof![Just(Which::AsAsked), Just(Which::Default)],
    ) {
        let (version, copies) = range_after_first(named.as_deref(), first);
        let kept = named.is_some() && first == Which::AsAsked;
        prop_assert_eq!(
            copies,
            if kept { Copies::KeepNamed } else { Copies::KeepNumbered }
        );
        prop_assert_eq!(version, if kept { named } else { None });
    }

    /// An answer in the copy its step asked for is taken as that step's,
    /// whatever the play holds to. The numbered copy served for a named
    /// one is taken, if at all, as the default copy. A range kept to its
    /// named copy takes that copy alone, and no play takes a copy that
    /// is neither the one named nor the numbered one for a named ask, nor
    /// a range one that is neither.
    #[test]
    fn a_play_takes_the_copy_asked_and_a_kept_copy_alone(
        (which, named) in step_asking(),
        copies in copies(),
        copy in copy_served(),
    ) {
        let taken = taken(which, named, copies, copy);
        let asked_for = if named { CopyServed::Named } else { CopyServed::Numbered };
        if copy == asked_for {
            prop_assert_eq!(taken, Some(which));
        }
        if named && copy == CopyServed::Numbered {
            prop_assert!(taken.is_none_or(|as_| as_ == Which::Default));
        }
        if named && copies == Copies::KeepNamed {
            prop_assert_eq!(taken.is_some(), copy == CopyServed::Named);
        }
        if named && copy == CopyServed::Other {
            prop_assert_eq!(taken, None);
        }
        // The named copy is taken as named, whichever step it served.
        if copy == CopyServed::Named {
            prop_assert_eq!(taken, Some(Which::AsAsked));
        }
        // A play holding to one copy, the named one or the numbered,
        // takes no other.
        if copies != Copies::FallBack && copy == CopyServed::Other {
            prop_assert_eq!(taken, None);
        }
    }
}
