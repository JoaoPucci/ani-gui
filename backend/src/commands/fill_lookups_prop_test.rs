//! Property coverage for the key a fill lookup is shared under: two
//! lookups share only when they ask the same endpoint about the same
//! show.

use super::*;
use proptest::prelude::*;

/// An AniList endpoint as the tests give one, or production's `None`.
fn endpoint() -> impl Strategy<Value = Option<String>> {
    proptest::option::of("(http://127\\.0\\.0\\.1:[0-9]{1,5})?")
}

proptest! {
    #[test]
    fn two_lookups_share_a_key_only_for_the_same_endpoint_and_show(
        a_base in endpoint(),
        a_id in "[0-9]{1,6}",
        b_base in endpoint(),
        b_id in "[0-9]{1,6}",
    ) {
        let same = a_base.as_deref().unwrap_or("") == b_base.as_deref().unwrap_or("")
            && a_id == b_id;
        prop_assert_eq!(
            key(&a_id, a_base.as_deref()) == key(&b_id, b_base.as_deref()),
            same
        );
    }

    #[test]
    fn a_lookup_a_retry_leads_is_never_under_a_page_s_key(
        a_base in endpoint(),
        a_id in "[0-9]{1,6}",
        b_base in endpoint(),
        b_id in "[0-9]{1,6}",
    ) {
        let led = retry_led(&key(&a_id, a_base.as_deref()));
        prop_assert_ne!(led, key(&b_id, b_base.as_deref()));
    }
}
