//! Property coverage for the two rules a reading decides who to ask
//! by: whether the sources read so far reach far enough, and whether
//! what a source kept settles what it holds.

use proptest::prelude::*;

use super::*;
use crate::offer::merge::Holdings;
use crate::sources::{SourceError, Survey};

fn facts() -> impl Strategy<Value = Facts> {
    prop_oneof![
        Just(Facts::Unknown),
        Just(Facts::NotCarried),
        Just(Facts::NothingNamed),
        proptest::option::weighted(0.8, 0u32..30).prop_map(|reach| {
            Facts::Carried(Holdings {
                reach,
                ..Holdings::default()
            })
        }),
    ]
}

fn views() -> impl Strategy<Value = Vec<SourceView>> {
    proptest::collection::vec(
        (
            prop_oneof![
                Just(Standing::Usable),
                Just(Standing::Unusable),
                Just(Standing::Silent),
            ],
            facts(),
        )
            .prop_map(|(standing, facts)| SourceView {
                standing,
                facts,
                pending: false,
            }),
        0..4,
    )
}

fn ceiling() -> impl Strategy<Value = Ceiling> {
    prop_oneof![
        Just(Ceiling::Unknown),
        (1u32..30).prop_map(Ceiling::Count),
        (1u32..30).prop_map(Ceiling::Hint),
    ]
}

/// The furthest a source that can be asked says it holds the show.
fn furthest(views: &[SourceView]) -> Option<u32> {
    views
        .iter()
        .filter(|view| view.standing == Standing::Usable)
        .filter_map(|view| match &view.facts {
            Facts::Carried(held) => held.reach,
            _ => None,
        })
        .max()
}

proptest! {
    /// The next source asked by number is left alone exactly when one
    /// that can be asked already reaches the count or the hint, or,
    /// with neither, holds any episode at all. A source that cannot
    /// be asked, or did not answer, never spares the next one.
    #[test]
    fn the_sources_read_reach_far_enough_only_by_one_that_can_be_asked(
        views in views(),
        ceiling in ceiling(),
    ) {
        let needed = match ceiling {
            Ceiling::Count(n) | Ceiling::Hint(n) => n,
            Ceiling::Unknown => 1,
        };
        let enough = furthest(&views).is_some_and(|reach| reach >= needed);
        prop_assert_eq!(far_enough(&views, ceiling), enough);

        for standing in [Standing::Unusable, Standing::Silent] {
            let down: Vec<SourceView> = views
                .iter()
                .cloned()
                .map(|view| SourceView { standing, ..view })
                .collect();
            prop_assert!(!far_enough(&down, ceiling));
        }
    }

    /// One more source read never makes the reach fall short.
    #[test]
    fn reading_one_more_source_never_makes_the_reach_fall_short(
        views in views(),
        more in views(),
        ceiling in ceiling(),
    ) {
        let mut all = views.clone();
        all.extend(more);
        prop_assert!(!far_enough(&views, ceiling) || far_enough(&all, ceiling));
    }

    /// What a source kept settles what it holds when it is a count or
    /// a plain "not here", and nothing else does: a show held with
    /// its extent unread, a refusal by name and silence are each
    /// asked again.
    #[test]
    fn what_was_kept_settles_only_as_a_count_or_a_plain_no(reach in proptest::option::of(0u32..30)) {
        let survey = Survey { reach, extras: Vec::new(), versions: Vec::new() };
        prop_assert_eq!(settles(&Facts::of(&Ok(survey))), reach.is_some());
        prop_assert!(settles(&Facts::of(&Err(SourceError::NotCarried))));
        for unsettling in [
            SourceError::NothingNamed,
            SourceError::Inconclusive,
            SourceError::NoSuchEpisode,
        ] {
            prop_assert!(!settles(&Facts::of(&Err(unsettling))));
        }
    }
}
