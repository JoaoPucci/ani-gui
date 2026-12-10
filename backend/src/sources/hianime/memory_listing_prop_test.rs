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

/// A listing of whole episodes 1 to `n`, ids 100 + row, with a recap
/// tagged after episode `at` when given.
fn listing(n: u32, at: Option<u32>) -> Vec<EpisodeRef> {
    let mut rows = Vec::new();
    let mut slot = 0;
    for number in 1..=n {
        slot += 1;
        rows.push(EpisodeRef {
            id: 100 + u64::from(slot),
            number: slot,
            number2: (slot != number).then(|| number.to_string()),
            former_tag: None,
            title: None,
        });
        if at == Some(number) {
            slot += 1;
            rows.push(EpisodeRef {
                id: 100 + u64::from(slot),
                number: slot,
                number2: Some(format!("{number}.5")),
                former_tag: None,
                title: None,
            });
        }
    }
    rows
}

proptest! {
    /// Read from a listing: with no recap before its last whole
    /// episode, an appended extra is at its row. With one, no extra is
    /// at its row until the rows of the episode after the recap are
    /// read; then every extra is when they name that episode by its
    /// row, and none is when they name it by its own number.
    #[test]
    fn an_extra_is_at_its_row_only_where_nothing_before_it_is_skipped(
        n in 2u32..20,
        at in proptest::option::of(1u32..19),
        by_row in any::<bool>(),
    ) {
        let at = at.filter(|at| *at < n);
        let mut episodes = listing(n, at);
        let last = u32::try_from(episodes.len()).expect("short");
        episodes.push(EpisodeRef {
            id: 900,
            number: last + 1,
            number2: Some(format!("{n}.5")),
            former_tag: None,
            title: None,
        });
        let picked = Picked {
            provider: crate::scraper::provider::ProviderId::Hianime,
            title: "A Show",
            copies: vec![crate::commands::listing_picked::CopyRead {
                kind: None,
                key: "hianime:a-1".to_string(),
                episodes: &episodes,
            }],
            unread_past: false,
            rows: Vec::new(),
        };
        let mut read = Listing::read(&picked);
        let extras = read.copies[0].extras.clone();
        let appended = extras.iter().find(|e| e.appended).expect("appended");
        let Some(at) = at else {
            prop_assert!(read.by_its_row(appended));
            return Ok(());
        };
        for extra in &extras {
            prop_assert!(!read.by_its_row(extra), "unconfirmed past {}.5", at);
        }
        // Episode at + 1 sits one row past its number.
        let (own, slot) = (at + 1, at + 2);
        let named = if by_row { slot } else { own };
        read.taught("hianime:a-1", &own.to_string(), &Episode {
            slot,
            rows: vec![Row {
                mode: "sub".to_string(),
                name: "HD-1".to_string(),
                embed_url: format!("https://a.invalid/stream/mal/9/{named}/sub"),
            }],
        });
        for extra in &extras {
            prop_assert_eq!(read.by_its_row(extra), by_row);
        }
    }

    /// Rows that all name the episode after a recap by its own number
    /// settle it as skipping the recap, by its row as counting it, and
    /// rows naming neither settle nothing; nor does an episode whose
    /// number is its row.
    #[test]
    fn the_rows_after_a_recap_settle_how_the_numbering_counts(
        own in 1u32..40,
        shift in 1u32..3,
        other in 60u32..80,
        modes in proptest::collection::vec(mode(), 1..4),
    ) {
        let slot = own + shift;
        let rows = |episode: u32| -> Vec<Row> {
            modes
                .iter()
                .map(|mode| Row {
                    mode: mode.clone(),
                    name: "HD-1".to_string(),
                    embed_url: format!("https://a.invalid/stream/mal/9/{episode}/{mode}"),
                })
                .collect()
        };
        let label = own.to_string();
        prop_assert_eq!(settle(&label, slot, &rows(own)), Some(Alignment::Aligned));
        prop_assert_eq!(settle(&label, slot, &rows(slot)), Some(Alignment::Misaligned));
        prop_assert_eq!(settle(&label, slot, &rows(other)), None);
        prop_assert_eq!(settle(&label, own, &rows(own)), None);
        prop_assert_eq!(settle("6.5", slot, &rows(slot)), None);
    }

    /// Each episode read is placed by the copy that lists it, at the
    /// row it is listed in; rows read for an episode no copy lists are
    /// left.
    #[test]
    fn rows_read_are_kept_under_the_episode_that_lists_them(
        n in 1u32..20,
        at in proptest::option::of(1u32..20),
        ids in proptest::collection::vec(90u64..130, 0..6),
    ) {
        let episodes = listing(n, at);
        let picked = Picked {
            provider: crate::scraper::provider::ProviderId::Hianime,
            title: "A Show",
            copies: vec![crate::commands::listing_picked::CopyRead {
                kind: None,
                key: "hianime:a-1".to_string(),
                episodes: &episodes,
            }],
            unread_past: false,
            rows: ids.iter().map(|id| (*id, Vec::new())).collect(),
        };
        let read = episodes_read(&picked);
        let listed: Vec<&u64> = ids.iter().filter(|id| episodes.iter().any(|e| e.id == **id)).collect();
        prop_assert_eq!(read.len(), listed.len());
        for ((key, label, episode), id) in read.iter().zip(listed) {
            let row = episodes.iter().find(|e| e.id == *id).expect("listed");
            prop_assert_eq!(key.as_str(), "hianime:a-1");
            prop_assert_eq!(episode.slot, row.number);
            prop_assert_eq!(label, &label_of(row, 0));
        }
    }

    /// An earlier version's number is kept for the rows that had one,
    /// under the label each has now, unless a row carries that number
    /// now: then what is kept under it may be that row's.
    #[test]
    fn an_earlier_number_is_kept_only_where_no_row_carries_it(
        n in 2u32..20,
        at in 1u32..19,
        former in proptest::collection::vec(proptest::option::of(any::<bool>()), 0..22),
    ) {
        let at = at.min(n - 1);
        let carried = format!("{at}.5");
        let mut episodes = listing(n, Some(at));
        for (row, former) in episodes.iter_mut().zip(&former) {
            row.former_tag = former.map(|carried_now| {
                if carried_now { carried.clone() } else { format!("{}.5", row.number + 20) }
            });
        }
        let extras = extras_of(&episodes, false);
        prop_assert!(extras.iter().any(|extra| extra.label == carried));
        let formers = formers_of(&episodes, &extras);
        let kept: Vec<&EpisodeRef> = episodes
            .iter()
            .filter(|e| e.former_tag.as_ref().is_some_and(|f| *f != carried))
            .collect();
        prop_assert_eq!(formers.len(), kept.len());
        for ((label, number), row) in formers.iter().zip(kept) {
            prop_assert_eq!(label, &label_of(row, 0));
            prop_assert_eq!(Some(number.as_str()), row.former_tag.as_deref());
            prop_assert_ne!(number, &carried);
        }
    }
}
