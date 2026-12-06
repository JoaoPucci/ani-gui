//! The address megaplay and zokoanime serve an episode at, over every
//! entry and episode.

use super::*;
use proptest::prelude::*;

proptest! {
    #[test]
    fn a_page_is_the_sites_mal_address_for_sub_and_dub(
        mal in any::<u32>(),
        episode in any::<u32>(),
        dub in any::<bool>(),
    ) {
        let mode = if dub { "dub" } else { "sub" };
        prop_assert_eq!(
            page_url(MEGAPLAY_BASE, mal, episode, mode).expect("a known mode"),
            format!("https://megaplay.buzz/stream/mal/{mal}/{episode}/{mode}")
        );
        prop_assert_eq!(
            page_url(ZOKOANIME_BASE, mal, episode, mode).expect("a known mode"),
            format!("https://zokoanime.video/stream/mal/{mal}/{episode}/{mode}")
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
