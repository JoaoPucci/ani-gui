//! The switches over every list a settings file can hold.

use super::*;
use crate::sources::registry::ORDER;
use proptest::prelude::*;

/// A list a hand-edited file could hold: known labels and other
/// words, in any order, repeated.
fn list() -> impl Strategy<Value = Vec<String>> {
    let known: Vec<String> = ORDER.iter().map(|id| id.label().to_string()).collect();
    proptest::collection::vec(
        prop_oneof![proptest::sample::select(known), "\\PC{0,12}",],
        0..8,
    )
}

proptest! {
    /// However the list reads, some source stays on.
    #[test]
    fn never_every_source_off(list in list()) {
        prop_assert!(!switches(&list).on().is_empty());
    }

    /// The sources that are on keep the order they are asked in: a
    /// switch takes a source out and moves none.
    #[test]
    fn the_order_never_moves(list in list()) {
        let on = switches(&list).on();
        let in_order: Vec<SourceId> = ORDER.iter().copied().filter(|id| on.contains(id)).collect();
        prop_assert_eq!(on, in_order);
    }

    /// A source is off exactly when its label is listed, unless every
    /// source is, and then only the first is on.
    #[test]
    fn a_source_is_off_exactly_when_listed(list in list()) {
        let switches = switches(&list);
        let named = |id: &SourceId| list.iter().any(|l| l == id.label());
        let every = ORDER.iter().all(named);
        for id in ORDER {
            let on = if every { *id == ORDER[0] } else { !named(id) };
            prop_assert_eq!(switches.is_on(*id), on, "{:?}", id);
            prop_assert_eq!(switches.on().contains(id), on, "{:?}", id);
        }
    }
}

proptest! {
    /// Over the sources a build can build: someone is on whenever
    /// anyone can be built, everyone on can be built, the order never
    /// moves, and the switched-on ones that can be built are exactly
    /// who is on unless there are none, when it is the first that can.
    #[test]
    fn someone_that_can_be_built_is_on_whenever_anyone_can_be(
        list in list(),
        can in proptest::collection::vec(any::<bool>(), ORDER.len()),
    ) {
        let can_build = |id: SourceId| can[id.position()];
        let switches = switches(&list);
        let on = switches.buildable(can_build);
        let buildable: Vec<SourceId> = ORDER.iter().copied().filter(|id| can_build(*id)).collect();
        prop_assert_eq!(on.is_empty(), buildable.is_empty());
        let wanted: Vec<SourceId> = buildable.iter().copied().filter(|id| switches.is_on(*id)).collect();
        if wanted.is_empty() {
            prop_assert_eq!(on, buildable.into_iter().take(1).collect::<Vec<_>>());
        } else {
            prop_assert_eq!(on, wanted);
        }
    }
}
