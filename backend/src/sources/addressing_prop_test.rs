//! Property coverage for which shows a source can be asked about.

use super::*;
use proptest::prelude::*;

proptest! {
    /// Whatever else is known of a show, a source asked by tracker
    /// number can be asked about it exactly when the show has a
    /// MyAnimeList number, and a source with a list of its own always
    /// can.
    #[test]
    fn a_show_is_addressed_by_number_exactly_when_it_has_one(
        kitsu_id in "[0-9]{1,6}",
        title in "\\PC{0,20}",
        aliases in proptest::collection::vec("\\PC{0,12}", 0..4),
        mal_id in proptest::option::of(any::<u32>()),
        episode_count in proptest::option::of(any::<u32>()),
    ) {
        let show = ShowQuery {
            kitsu_id,
            title,
            aliases,
            mal_id,
            episode_count,
            filing: Filing::Unread,
            episodes: Vec::new(),
        };
        prop_assert_eq!(Addressing::ByTrackerNumber.addresses(&show), mal_id.is_some());
        prop_assert!(Addressing::ByOwnListing.addresses(&show));
    }
}
