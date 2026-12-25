//! Which site a page is, over every address on every host.

use proptest::prelude::*;

use super::*;

fn path() -> impl Strategy<Value = String> {
    proptest::collection::vec("[a-z0-9-]{1,8}", 0..5).prop_map(|parts| parts.join("/"))
}

proptest! {
    /// A page is the site whose own host serves it, whatever its
    /// path, and no site's on a host neither serves from.
    #[test]
    fn a_page_is_the_site_whose_host_serves_it(
        path in path(),
        mirror in 1u8..10,
        other in "[a-z]{3,10}\\.(site|net|invalid)",
    ) {
        prop_assert_eq!(
            DirectSite::of_page(&format!("{MEGAPLAY_BASE}/{path}")),
            Some(DirectSite::Megaplay)
        );
        prop_assert_eq!(
            DirectSite::of_page(&format!("https://megaplay-{mirror}.buzz/{path}")),
            Some(DirectSite::Megaplay)
        );
        prop_assert_eq!(
            DirectSite::of_page(&format!("{ZOKOANIME_BASE}/{path}")),
            Some(DirectSite::Zokoanime)
        );
        prop_assert_eq!(DirectSite::of_page(&format!("https://{other}/{path}")), None);
    }
}
