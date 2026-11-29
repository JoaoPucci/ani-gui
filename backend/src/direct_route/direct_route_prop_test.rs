//! The direct route's order and counts, over every input.

use super::counts::{ended, Counts, Ended};
use super::*;
use proptest::prelude::*;

fn configured() -> impl Strategy<Value = Vec<ProviderId>> {
    proptest::sample::subsequence(vec![ProviderId::Megaplay, ProviderId::Hianime], 0..=2)
}

proptest! {
    #[test]
    fn the_direct_route_is_walked_only_on_and_placed(
        order in configured(),
        on in any::<bool>(),
        placed in any::<bool>(),
    ) {
        let routed = routed_order(on, &order, placed);
        prop_assert_eq!(
            routed.contains(&ProviderId::Megaplay),
            on && placed && order.contains(&ProviderId::Megaplay)
        );
        // The rest keep their configured order.
        let rest: Vec<_> = order.iter().copied().filter(|p| *p != ProviderId::Megaplay).collect();
        let routed_rest: Vec<_> = routed.iter().copied().filter(|p| *p != ProviderId::Megaplay).collect();
        prop_assert_eq!(rest, routed_rest);
    }

    #[test]
    fn off_is_the_configured_order_without_the_direct_route(placed in any::<bool>()) {
        prop_assert_eq!(
            routed_order(false, &[ProviderId::Megaplay, ProviderId::Hianime], placed),
            vec![ProviderId::Hianime]
        );
    }

    #[test]
    fn a_walk_is_counted_by_who_answered_and_what_was_asked(
        listed in any::<bool>(),
        asked in any::<bool>(),
        by in proptest::option::of(proptest::sample::select(vec![ProviderId::Megaplay, ProviderId::Hianime])),
    ) {
        // Asked implies listed: a provider is asked only from the order.
        let listed = listed || asked;
        let how = ended(listed, asked, by);
        match by {
            None => prop_assert_eq!(how, None),
            Some(ProviderId::Megaplay) => prop_assert_eq!(how, Some(Ended::Direct)),
            Some(_) if asked => prop_assert_eq!(how, Some(Ended::Fallback)),
            Some(_) if listed => prop_assert_eq!(how, None),
            Some(_) => prop_assert_eq!(how, Some(Ended::Unplaced)),
        }
    }

    #[test]
    fn each_walk_adds_one_to_exactly_its_count(
        start in (0u64..1000, 0u64..1000, 0u64..1000),
        how in proptest::sample::select(vec![Ended::Direct, Ended::Fallback, Ended::Unplaced]),
    ) {
        let before = Counts { direct: start.0, fallback: start.1, unplaced: start.2 };
        let after = before.with(how);
        let total = |c: Counts| c.direct + c.fallback + c.unplaced;
        prop_assert_eq!(total(after), total(before) + 1);
        match how {
            Ended::Direct => prop_assert_eq!(after.direct, before.direct + 1),
            Ended::Fallback => prop_assert_eq!(after.fallback, before.fallback + 1),
            Ended::Unplaced => prop_assert_eq!(after.unplaced, before.unplaced + 1),
        }
    }

    #[test]
    fn the_cap_is_never_past_either_known_count(
        aired in proptest::option::of(0u32..2000),
        kitsu in proptest::option::of(0u32..2000),
    ) {
        let cap = place::episode_cap(aired, kitsu);
        if let Some(cap) = cap {
            prop_assert!(cap > 0);
            if let Some(a) = aired { prop_assert!(cap <= a); }
            if let Some(k) = kitsu.filter(|k| *k > 0) { prop_assert!(cap <= k); }
        } else {
            // Nothing to cap by, or nothing aired: never a cap of zero.
            let known = kitsu.filter(|k| *k > 0);
            prop_assert!(
                (aired.is_none() && known.is_none()) || aired == Some(0),
                "{:?} {:?}", aired, kitsu
            );
        }
    }

    #[test]
    fn a_show_alone_on_its_entry_lists_each_episode_as_the_entrys_own(
        mal in any::<u32>(),
        cap in 1u32..500,
    ) {
        let map = crate::account::episode_map::EpisodeMap::identity(
            crate::account::episode_map::Identity::CountUnknown,
        );
        let rows = place::listing(mal, &map, cap);
        prop_assert_eq!(rows.len(), cap as usize);
        for (i, row) in rows.iter().enumerate() {
            let k = u32::try_from(i).expect("small") + 1;
            prop_assert_eq!(row.number, k);
            prop_assert_eq!(crate::scraper::direct::unpack(row.id), (mal, k));
        }
    }
}
