//! Why a show is not asked by number, against where it is asked.

use proptest::prelude::*;

use super::*;
use crate::sources::{Filing, Numbered};

fn filing() -> impl Strategy<Value = Filing> {
    prop_oneof![
        Just(Filing::Unread),
        Just(Filing::NoEntry),
        Just(Filing::Alone),
        Just(Filing::Unexplained),
        (0u32..40, 0u32..40).prop_map(|(lead, count)| Filing::Shared { lead, count }),
    ]
}

proptest! {
    /// A reason is given exactly where asking by number has no address
    /// for the show, or, for an episode of a shared entry, none for
    /// that episode; never where it has one, or knows nothing.
    #[test]
    fn a_reason_exactly_where_there_is_no_address(
        mal in proptest::option::of(1u32..100),
        filing in filing(),
        episode in proptest::option::of(1u32..60),
    ) {
        let show = ShowQuery {
            kitsu_id: "7".into(),
            title: "A Show".into(),
            aliases: Vec::new(),
            mal_id: mal,
            episode_count: None,
            year: None,
            subtype: None,
            status: None,
            filing,
            episodes: Vec::new(),
        };
        let found = why(&show, episode);
        match show.numbered(episode.unwrap_or(1)) {
            Numbered::Nowhere => prop_assert!(matches!(found, Some(Why::NoNumber | Why::Unexplained))),
            Numbered::NoSuchEpisode => prop_assert_eq!(
                found,
                (episode.is_some() && matches!(filing, Filing::Shared { .. })).then_some(Why::OutsideShare)
            ),
            Numbered::At { .. } | Numbered::Unread => prop_assert_eq!(found, None),
        }
    }
}
