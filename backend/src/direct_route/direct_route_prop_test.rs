//! The direct route's order and counts, over every input.

use super::counts::{ended, Counts, Ended};
use super::*;
use proptest::prelude::*;

fn configured() -> impl Strategy<Value = Vec<ProviderId>> {
    proptest::sample::subsequence(vec![ProviderId::Megaplay, ProviderId::Hianime], 0..=2)
}

proptest! {
    /// A range names its last episode, or past every listing when it
    /// starts at 0, which no listing names.
    #[test]
    fn a_range_names_its_last_episode_unless_it_starts_at_0(first in 0u32..50, len in 0u32..50) {
        let last = first + len;
        let want = if first == 0 { u32::MAX } else { last };
        prop_assert_eq!(upto_for_range(first, last), Some(want));
    }

    /// A whole episode number from 1 is the episode a walk plays; any
    /// other text but none is past every listing, and none names no
    /// episode.
    #[test]
    fn a_walk_names_its_episode_as_the_listing_can(episode in "\\PC{0,8}") {
        let got = upto_for(&episode);
        match episode.trim().parse::<u32>() {
            Ok(n) if n > 0 => prop_assert_eq!(got, Some(n)),
            Ok(_) => prop_assert_eq!(got, Some(u32::MAX)),
            Err(_) if episode.trim().is_empty() => prop_assert_eq!(got, None),
            Err(_) => prop_assert_eq!(got, Some(u32::MAX)),
        }
    }

    /// A placed show takes a play exactly when the episode asked is
    /// one it lists, and a walk naming no episode always.
    #[test]
    fn a_show_takes_a_play_only_within_its_count(
        cap in 0u32..2_000,
        upto in proptest::option::of(any::<u32>()),
    ) {
        let map = crate::account::episode_map::EpisodeMap::identity(
            crate::account::episode_map::Identity::CountUnknown,
        );
        let show = crate::scraper::direct::DirectShow {
            kitsu_id: "1".into(),
            title: "Show".into(),
            listing: place::listing(7, &map, cap),
        };
        prop_assert_eq!(place::counts_up_to(&show, upto), upto.is_none_or(|n| n <= cap));
    }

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
    fn the_cap_is_kitsus_count_unless_the_show_is_on_air(
        aired in proptest::option::of(0u32..2000),
        on_air in any::<bool>(),
        kitsu in proptest::option::of(0u32..2000),
    ) {
        let cap = place::episode_cap(aired, on_air, kitsu);
        let known = kitsu.filter(|k| *k > 0);
        match (cap, known) {
            // Kitsu's count stands for a show off air, whatever AniList
            // counts; on air, what has aired, never past Kitsu's count.
            (Some(cap), Some(k)) if on_air && aired.is_some() => {
                prop_assert_eq!(cap, aired.unwrap_or(0).min(k));
            }
            (Some(cap), Some(k)) => prop_assert_eq!(cap, k),
            (Some(cap), None) => prop_assert_eq!(Some(cap), aired),
            // No cap: nothing to count by, or nothing aired yet.
            (None, Some(_)) => prop_assert!(on_air && aired == Some(0)),
            (None, None) => prop_assert!(aired.unwrap_or(0) == 0),
        }
        prop_assert_ne!(cap, Some(0));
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

proptest! {
    /// A walk naming a version goes past every listing, so without the
    /// route; one naming none names what `upto_for` names.
    #[test]
    fn a_version_walks_past_every_listing(episode in "[0-9.]{0,6}", named: bool) {
        let want = if named { Some(u32::MAX) } else { upto_for(&episode) };
        prop_assert_eq!(upto_for_version(&episode, named), want);
    }
}
