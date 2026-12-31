//! Property coverage for the key a fill lookup is shared under: two
//! lookups share only when they ask the same endpoint about the same
//! show.

use super::*;
use proptest::prelude::*;

/// An AniList endpoint as the tests give one, or production's `None`.
/// Nothing passes an empty endpoint, which the key reads as `None`.
fn endpoint() -> impl Strategy<Value = Option<String>> {
    proptest::option::of("http://127\\.0\\.0\\.1:[0-9]{1,5}")
}

/// A lookup: its endpoint and its show.
fn lookup() -> impl Strategy<Value = (Option<String>, String)> {
    (endpoint(), "[0-9]{1,6}")
}

/// Two lookups, the second as often the first as one of its own, so
/// the case of one lookup asked twice is drawn as often as two apart.
fn two_lookups() -> impl Strategy<Value = ((Option<String>, String), (Option<String>, String))> {
    lookup().prop_flat_map(|a| {
        let b = prop_oneof![Just(a.clone()), lookup()];
        (Just(a), b)
    })
}

proptest! {
    #[test]
    fn two_lookups_share_a_key_only_for_the_same_endpoint_and_show(
        ((a_base, a_id), (b_base, b_id)) in two_lookups(),
    ) {
        let same = a_base == b_base && a_id == b_id;
        prop_assert_eq!(
            key(&a_id, a_base.as_deref()) == key(&b_id, b_base.as_deref()),
            same
        );
    }

    #[test]
    fn a_lookup_a_retry_leads_is_never_under_a_page_s_key(
        ((a_base, a_id), (b_base, b_id)) in two_lookups(),
    ) {
        let led = retry_led(&key(&a_id, a_base.as_deref()));
        prop_assert_ne!(led, key(&b_id, b_base.as_deref()));
    }
}

/// Where an endpoint's port ends and the show's id begins is kept: a
/// port of 1 asking about show 23 is not a port of 12 asking about
/// show 3.
#[test]
fn the_endpoint_and_the_show_do_not_run_together() {
    assert_ne!(
        key("23", Some("http://127.0.0.1:1")),
        key("3", Some("http://127.0.0.1:12"))
    );
}
