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
        let expected: Vec<(Step, SiteAccess)> = plan
            .steps
            .iter()
            .filter_map(|step| match step.skip {
                None => Some((*step, SiteAccess::Open)),
                Some(Skip::Unusable)
                    if step.source.descriptor().addressing == Addressing::ByOwnListing =>
                {
                    Some((*step, SiteAccess::Closed))
                }
                Some(_) => None,
            })
            .collect();
        let walked: Vec<(Step, SiteAccess)> =
            plan.walked().map(|(step, site)| (*step, site)).collect();
        prop_assert_eq!(walked, expected);
    }
}
