//! Properties of what hianime's memory derives from what it reads.

use proptest::prelude::*;

use super::*;

fn host() -> impl Strategy<Value = String> {
    prop_oneof![Just("a.invalid".to_string()), Just("b.invalid".to_string())]
}

fn mode() -> impl Strategy<Value = String> {
    prop_oneof![Just("sub".to_string()), Just("dub".to_string())]
}

fn copy(key: String) -> Copy {
    Copy {
        label: None,
        key,
        extras: Vec::new(),
    }
}

proptest! {
    /// A numbered address moved from its own row to another names the
    /// other row and nothing else changes; moved back, it is what it
    /// was. One naming another row is not moved.
    #[test]
    fn a_numbered_address_moves_between_rows_and_back(
        host in host(),
        entry in 1u32..100_000,
        from in 1u32..2000,
        to in 1u32..2000,
        mode in mode(),
    ) {
        let url = format!("https://{host}/stream/mal/{entry}/{from}/{mode}");
        let moved = renumbered(&url, from, to).expect("its own row");
        prop_assert_eq!(numbered(&moved), Some((entry, to)));
        prop_assert_eq!(
            moved.clone(),
            format!("https://{host}/stream/mal/{entry}/{to}/{mode}")
        );
        prop_assert_eq!(renumbered(&moved, to, from), Some(url.clone()));
        if from != to {
            prop_assert_eq!(renumbered(&url, to, from), None);
        }
    }

    /// An untagged row is labelled by its row less the listing's shift,
    /// and a whole tag by its number less the shift.
    #[test]
    fn whole_rows_are_labelled_by_their_number_less_the_shift(
        number in 1u32..5000,
        offset in 0u32..5000,
        tagged in any::<bool>(),
    ) {
        let row = EpisodeRef {
            id: 1,
            number: if tagged { 1 } else { number },
            number2: tagged.then(|| number.to_string()),
            former_tag: None,
            title: None,
        };
        prop_assert_eq!(label_of(&row, offset), number.saturating_sub(offset).to_string());
    }

    /// A listing read again keeps nothing rows taught of a copy it no
    /// longer lists, and keeps what they taught of every copy it still
    /// lists under the same key.
    #[test]
    fn a_replaced_listing_keeps_only_what_it_still_lists(
        before_keys in proptest::collection::btree_set(0u8..6, 0..4),
        after_keys in proptest::collection::btree_set(0u8..6, 0..4),
        base in proptest::option::of(0u8..6),
        modes in proptest::collection::vec((0u8..6, mode()), 0..8),
    ) {
        let key = |k: u8| format!("hianime:show-{k}");
        let before = Listing {
            copies: before_keys.iter().map(|k| copy(key(*k))).collect(),
            base: base.map(key),
            carries: modes.iter().map(|(k, m)| (key(*k), m.clone())).collect(),
            ..Listing::default()
        };
        let read = Listing {
            copies: after_keys.iter().map(|k| copy(key(*k))).collect(),
            ..Listing::default()
        };
        let after = read.clone().replacing(Some(&before));
        prop_assert_eq!(&after.copies, &read.copies);
        let listed = |k: &String| after_keys.iter().any(|a| key(*a) == *k);
        prop_assert_eq!(after.base.clone(), before.base.clone().filter(listed));
        for (k, m) in &before.carries {
            prop_assert_eq!(after.carries(k, m), listed(k));
        }
        prop_assert_eq!(read.clone().replacing(None), read);
    }
}
