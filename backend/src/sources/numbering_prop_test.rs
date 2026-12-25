//! Property coverage for where a show's episode is asked for by
//! tracker number.

use std::num::NonZeroU32;

use super::*;
use proptest::prelude::*;

fn filing() -> impl Strategy<Value = Filing> {
    prop_oneof![
        Just(Filing::Unread),
        Just(Filing::NoEntry),
        Just(Filing::Alone),
        Just(Filing::Unexplained),
        (any::<u32>(), any::<u32>()).prop_map(|(lead, count)| Filing::Shared { lead, count }),
        (0u32..40, 0u32..40).prop_map(|(lead, count)| Filing::Shared { lead, count }),
    ]
}

fn show(mal_id: Option<u32>, filing: Filing) -> ShowQuery {
    ShowQuery {
        kitsu_id: "1".to_string(),
        title: String::new(),
        aliases: Vec::new(),
        mal_id,
        episode_count: None,
        year: None,
        subtype: None,
        status: None,
        filing,
        episodes: Vec::new(),
    }
}

proptest! {
    /// An episode is given an address only on the show's own entry,
    /// only for a filing that explains it, and never for episode zero.
    #[test]
    fn an_address_is_only_ever_on_the_shows_own_entry(
        mal_id in proptest::option::of(any::<u32>()),
        filing in filing(),
        episode in prop_oneof![0u32..60, any::<u32>()],
    ) {
        let show = show(mal_id, filing);
        match show.numbered(episode) {
            Numbered::At { entry, episode: at } => {
                prop_assert_eq!(Some(entry), mal_id);
                prop_assert!(episode >= 1);
                prop_assert!(at >= episode);
                let explained = matches!(filing, Filing::Alone | Filing::Shared { .. });
                prop_assert!(explained);
            }
            Numbered::Unread => prop_assert_eq!(filing, Filing::Unread),
            Numbered::NoSuchEpisode | Numbered::Nowhere => {
                prop_assert_ne!(filing, Filing::Unread);
            }
        }
    }

    /// "No such episode" is said only of a show that is asked by
    /// number, and "no address" only of one that is not: a show with
    /// a number and a filing that explains it never answers "no
    /// address" for any episode, since a source would read that as
    /// not carrying the show.
    #[test]
    fn no_such_episode_is_said_only_of_a_show_asked_by_number(
        mal_id in proptest::option::of(any::<u32>()),
        filing in filing(),
        episode in prop_oneof![0u32..60, any::<u32>()],
    ) {
        let by_number =
            mal_id.is_some() && matches!(filing, Filing::Alone | Filing::Shared { .. });
        match show(mal_id, filing).numbered(episode) {
            Numbered::NoSuchEpisode => prop_assert!(by_number),
            Numbered::Nowhere => prop_assert!(!by_number),
            Numbered::At { .. } | Numbered::Unread => {}
        }
    }

    /// A filing that was not read answers nothing, whatever else the
    /// query holds, and no other filing answers "not read".
    #[test]
    fn only_an_unread_filing_is_unread(
        mal_id in proptest::option::of(any::<u32>()),
        filing in filing(),
        episode in any::<u32>(),
    ) {
        let unread = show(mal_id, filing).numbered(episode) == Numbered::Unread;
        prop_assert_eq!(unread, filing == Filing::Unread);
    }

    /// The entry's number for an episode leads back to the episode,
    /// and nothing else on the entry does.
    #[test]
    fn the_entrys_number_leads_back_to_the_shows(
        mal in any::<u32>(),
        filing in filing(),
        episode in prop_oneof![0u32..60, any::<u32>()],
    ) {
        let show = show(Some(mal), filing);
        if let Numbered::At { episode: at, .. } = show.numbered(episode) {
            prop_assert_eq!(show.number_of(at), Some(episode));
        }
        if let Some(own) = show.number_of(episode) {
            prop_assert_eq!(
                show.numbered(own),
                Numbered::At { entry: mal, episode }
            );
        }
    }

    /// Two parts filed one after the other on an entry never claim
    /// the same episode of it, and between them claim exactly the
    /// episodes their counts cover.
    #[test]
    fn the_parts_of_a_shared_entry_do_not_overlap(
        mal in any::<u32>(),
        first in 1u32..30,
        second in 1u32..30,
        at in 0u32..70,
    ) {
        let part1 = show(Some(mal), Filing::Shared { lead: 0, count: first });
        let part2 = show(Some(mal), Filing::Shared { lead: first, count: second });
        let owners = [part1.number_of(at), part2.number_of(at)];
        let claimed = owners.iter().flatten().count();
        prop_assert_eq!(claimed, usize::from(at >= 1 && at <= first + second));
        if at >= 1 && at <= first {
            prop_assert_eq!(owners[0], Some(at));
        }
        if at > first && at <= first + second {
            prop_assert_eq!(owners[1], Some(at - first));
        }
    }

    /// A length is read only from the episode's own record, and is
    /// never zero.
    #[test]
    fn a_length_is_the_episodes_own_and_never_zero(
        records in proptest::collection::btree_map(1u32..40, proptest::option::of(0u32..200), 0..12),
        episode in 0u32..45,
    ) {
        let mut show = show(Some(1), Filing::Alone);
        show.episodes = records
            .iter()
            .map(|(number, minutes)| EpisodeFacts {
                number: *number,
                length_minutes: minutes.and_then(NonZeroU32::new),
                aired_on: None,
            })
            .collect();
        let expected = records
            .get(&episode)
            .copied()
            .flatten()
            .and_then(NonZeroU32::new);
        prop_assert_eq!(show.length_minutes(episode), expected);
        prop_assert_eq!(show.facts(episode).map(|f| f.number), records.get(&episode).map(|_| episode));
    }
}
