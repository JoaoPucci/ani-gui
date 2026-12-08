//! Property coverage for which shows a source can be asked about.

use super::*;
use proptest::prelude::*;

proptest! {
    /// Whatever else is known of a show, a source asked by tracker
    /// number is left out only for a show that was read and has no
    /// MyAnimeList number, and a source with a list of its own never
    /// is. A show that was not read is put to both.
    #[test]
    fn a_show_is_left_out_by_number_only_when_it_is_known_to_have_none(
        kitsu_id in "[0-9]{1,6}",
        title in "\\PC{0,20}",
        aliases in proptest::collection::vec("\\PC{0,12}", 0..4),
        mal_id in proptest::option::of(any::<u32>()),
        episode_count in proptest::option::of(any::<u32>()),
        filing in prop_oneof![
            Just(Filing::Unread),
            Just(Filing::NoEntry),
            Just(Filing::Alone),
            Just(Filing::Unexplained),
            (0u32..40, 0u32..40).prop_map(|(lead, count)| Filing::Shared { lead, count }),
        ],
    ) {
        let show = ShowQuery {
            kitsu_id,
            title,
            aliases,
            mal_id,
            episode_count,
            year: None,
            subtype: None,
            status: None,
            filing,
            episodes: Vec::new(),
        };
        let by_number = Addressing::ByTrackerNumber.addresses(&show);
        prop_assert_eq!(by_number, mal_id.is_some() || filing == Filing::Unread);
        // A source that is left out is never one that would have
        // answered "nothing is known".
        if !by_number {
            prop_assert_ne!(show.numbered(1), Numbered::Unread);
        }
        prop_assert!(Addressing::ByOwnListing.addresses(&show));
    }
}
