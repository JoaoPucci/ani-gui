//! Property coverage for what a provider set knows: built from a
//! listing, then re-ordered any number of times.

use super::*;
use proptest::prelude::*;

fn provider() -> impl Strategy<Value = ProviderId> {
    proptest::sample::select(
        ProviderId::ALL
            .iter()
            .chain(ProviderId::TEST)
            .copied()
            .collect::<Vec<_>>(),
    )
}

fn order() -> impl Strategy<Value = Vec<ProviderId>> {
    proptest::collection::vec(provider(), 0..5)
}

/// `listed` with every provider kept at its first place.
fn once_each(listed: impl IntoIterator<Item = ProviderId>) -> Vec<ProviderId> {
    let mut seen = Vec::new();
    for provider in listed {
        if !seen.contains(&provider) {
            seen.push(provider);
        }
    }
    seen
}

proptest! {
    /// Whatever a set is built with and however often its walk is
    /// replaced: it knows every provider it was built with and every
    /// one a walk ever named, each once, in the order they first
    /// appeared, and nothing else. So a walked provider is always
    /// known, and a provider is never forgotten.
    #[test]
    fn a_set_knows_what_it_was_built_with_and_all_it_ever_walked(
        built_with in order(),
        walks in proptest::collection::vec(order(), 0..4),
    ) {
        let mut set = ProviderSet::listing(built_with.clone());
        let mut expected = once_each(built_with);
        prop_assert_eq!(set.known(), expected.as_slice());
        for walk in walks {
            set.set_order(walk.clone());
            expected = once_each(expected.into_iter().chain(walk.clone()));
            prop_assert_eq!(set.order(), walk.as_slice());
            prop_assert_eq!(set.known(), expected.as_slice());
            for walked in set.order() {
                prop_assert!(set.known().contains(walked), "{:?}", walked);
            }
        }
    }
}
