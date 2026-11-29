//! The direct route's addresses, over every entry and episode.

use super::*;
use proptest::prelude::*;

proptest! {
    #[test]
    fn every_entry_and_episode_reads_back_from_its_id(mal in any::<u32>(), episode in any::<u32>()) {
        prop_assert_eq!(unpack(pack(mal, episode)), (mal, episode));
    }

    #[test]
    fn two_pairs_never_share_an_id(
        a in (any::<u32>(), any::<u32>()),
        b in (any::<u32>(), any::<u32>()),
    ) {
        prop_assume!(a != b);
        prop_assert_ne!(pack(a.0, a.1), pack(b.0, b.1));
    }

    #[test]
    fn a_page_is_the_hosts_mal_address_for_sub_and_dub(
        mal in any::<u32>(),
        episode in any::<u32>(),
        dub in any::<bool>(),
    ) {
        let mode = if dub { "dub" } else { "sub" };
        prop_assert_eq!(
            page_url(MEGAPLAY_BASE, mal, episode, mode).expect("a known mode"),
            format!("https://megaplay.buzz/stream/mal/{mal}/{episode}/{mode}")
        );
    }

    #[test]
    fn no_other_mode_has_an_address(mode in "[a-z]{0,6}") {
        prop_assume!(mode != "sub" && mode != "dub");
        let refused = matches!(
            page_url(ZOKOANIME_BASE, 1, 1, &mode),
            Err(AniError::ParseFailed { .. })
        );
        prop_assert!(refused, "{}", mode);
    }
}
