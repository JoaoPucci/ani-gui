//! The neutral key: one per Kitsu entry, read back as that entry, and
//! never mistaken for a key a released version wrote.

use super::*;
use proptest::prelude::*;

#[test]
fn a_kitsu_entry_is_keyed_by_its_id() {
    assert_eq!(key("1555"), "kitsu:1555");
    assert_eq!(kitsu_of("kitsu:1555"), Some("1555"));
}

#[test]
fn keys_a_released_version_wrote_are_not_neutral() {
    // A labelled provider key, a bare id from before labels, and a
    // slug, as 0.19.x writes them.
    let labelled = format!(
        "{}:frieren-18542",
        crate::sources::registry::legacy_walk()[0].label()
    );
    for id in [
        labelled.as_str(),
        "naruto-shippuden-3687",
        "ReooPAxPMsHM4KPMY",
        "",
    ] {
        assert_eq!(kitsu_of(id), None, "{id}");
    }
}

#[test]
fn a_neutral_prefix_with_no_kitsu_id_after_it_is_no_key() {
    for id in ["kitsu:", "kitsu:abc", "kitsu: 12", "kitsu:12a"] {
        assert_eq!(kitsu_of(id), None, "{id}");
    }
}

proptest! {
    #[test]
    fn every_kitsu_id_reads_back_from_its_key(n in 1u64..u64::MAX) {
        let id = n.to_string();
        let k = key(&id);
        prop_assert_eq!(kitsu_of(&k), Some(id.as_str()));
    }

    #[test]
    fn no_key_without_the_prefix_is_neutral(id in "[A-Za-z0-9:-]{0,24}") {
        prop_assume!(!id.starts_with(PREFIX));
        prop_assert_eq!(kitsu_of(&id), None);
    }
}
