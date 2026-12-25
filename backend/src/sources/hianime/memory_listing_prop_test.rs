//! Properties of what hianime's memory derives from what it reads.

use proptest::prelude::*;

use super::*;
use crate::commands::play_native_versions::VersionKind;

fn host() -> impl Strategy<Value = String> {
    prop_oneof![Just("a.invalid".to_string()), Just("b.invalid".to_string())]
}

fn mode() -> impl Strategy<Value = String> {
    prop_oneof![Just("sub".to_string()), Just("dub".to_string())]
}

fn copy(key: String) -> Copy {
    Copy {
        key,
        ..Copy::default()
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

    /// A listing read again is what the read says: nothing the one
    /// before held of its copies, its gone guesses or its earlier
    /// numbers stays, short of a settled numbering past the same recap,
    /// which an unsettled one before it does not have.
    #[test]
    fn a_replaced_listing_is_the_read(
        before_keys in proptest::collection::btree_set(0u8..6, 0..4),
        after_keys in proptest::collection::btree_set(0u8..6, 0..4),
        gone in proptest::collection::vec((0u8..6, mode()), 0..8),
        unread_past in proptest::option::of(1u32..30),
    ) {
        let key = |k: u8| format!("hianime:show-{k}");
        let before = Listing {
            copies: before_keys
                .iter()
                .map(|k| Copy { unread_past, ..copy(key(*k)) })
                .collect(),
            gone: gone.iter().map(|(k, m)| (key(*k), "12.5".to_string(), m.clone())).collect(),
            formers: gone.iter().map(|(k, _)| (key(*k), "12.5".to_string(), "24.5".to_string())).collect(),
            ..Listing::default()
        };
        let read = Listing {
            copies: after_keys.iter().map(|k| copy(key(*k))).collect(),
            ..Listing::default()
        };
        prop_assert_eq!(read.clone().replacing(Some(&before)), read.clone());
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
            copies: vec![crate::commands::listing_picked::CopyRead {
                kind: None,
                key: "hianime:a-1".to_string(),
                title: "A Show",
                episodes: &episodes,
                unread_past: None,
            }],
            unread_past: None,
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
        // Each audio a row names by its row, once, on its host, in
        // order.
        let mut by_row: Vec<(String, String)> = modes
            .iter()
            .map(|mode| ("a.invalid".to_string(), mode.clone()))
            .collect();
        by_row.sort();
        by_row.dedup();
        prop_assert_eq!(
            settle(&label, slot, &rows(slot)),
            Some(Alignment::Misaligned { by_row })
        );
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
            copies: vec![crate::commands::listing_picked::CopyRead {
                kind: None,
                key: "hianime:a-1".to_string(),
                title: "A Show",
                episodes: &episodes,
                unread_past: None,
            }],
            unread_past: None,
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

/// A read of `episodes`, listed once, with `rows` read.
fn read_once(episodes: &[EpisodeRef], rows: Vec<(u64, Vec<ServerEmbed>)>) -> Picked<'_> {
    Picked {
        provider: crate::scraper::provider::ProviderId::Hianime,
        copies: vec![crate::commands::listing_picked::CopyRead {
            kind: None,
            key: "hianime:a-1".to_string(),
            title: "A Show",
            episodes,
            unread_past: None,
        }],
        unread_past: None,
        rows,
    }
}

/// Labels a request may carry: whole numbers, halves and nonsense.
fn asked() -> impl Strategy<Value = String> {
    prop_oneof![
        (0u32..45).prop_map(|n| n.to_string()),
        (0u32..45).prop_map(|n| format!("{n}.5")),
        "[a-z]{1,3}",
    ]
}

proptest! {
    /// Rows learned with a listing are always rows of that listing: the
    /// copy lists each episode read at the row it was read for, under
    /// the label it is kept under. Relabel the row and they are not.
    #[test]
    fn rows_learned_are_current_for_the_listing_learned_with_them(
        n in 1u32..20,
        at in proptest::option::of(1u32..20),
        ids in proptest::collection::vec(100u64..130, 0..6),
    ) {
        let episodes = listing(n, at);
        let picked = read_once(&episodes, ids.iter().map(|id| (*id, Vec::new())).collect());
        let read = Listing::read(&picked);
        for (key, label, episode) in episodes_read(&picked) {
            let copy = read.copies.iter().find(|c| c.key == key).expect("the copy read");
            prop_assert!(copy.lists_at(episode.slot, &label), "{} at {}", label, episode.slot);
            let other = format!("{label}0.25");
            prop_assert!(!copy.lists_at(episode.slot, &other));
            prop_assert!(!copy.lists_at(episode.slot + 100, &label));
        }
    }

    /// An episode asked is resolved to a label the copy lists, or to
    /// nothing: to itself where the copy lists it, else to the episode
    /// an earlier version gave that number, of that copy alone.
    #[test]
    fn an_asked_episode_resolves_to_a_label_the_copy_lists_or_to_nothing(
        n in 2u32..20,
        at in 1u32..19,
        former in proptest::collection::vec(proptest::option::of(20u32..40), 0..22),
        asked in asked(),
    ) {
        let at = at.min(n - 1);
        let mut episodes = listing(n, Some(at));
        for (row, former) in episodes.iter_mut().zip(&former) {
            row.former_tag = former.map(|f| format!("{f}.5"));
        }
        let mut read = Listing::read(&read_once(&episodes, Vec::new()));
        // Another copy's earlier numbers name nothing of this one.
        read.formers.push(("hianime:other-2".to_string(), format!("{at}.5"), asked.clone()));
        let copy = read.copies[0].clone();
        let lists = |label: &str| copy.listed.iter().any(|(_, l)| l == label);
        match read.listed_as(&copy, &asked) {
            Some(label) => {
                prop_assert!(lists(&label), "{} resolved to {}, unlisted", asked, label);
                if label != asked {
                    prop_assert!(!lists(&asked));
                    prop_assert_eq!(read.former(&copy.key, &label), Some(asked.as_str()));
                }
            }
            None => {
                prop_assert!(!lists(&asked));
                prop_assert!(read.formers.iter().all(|(k, _, f)| *k != copy.key || *f != asked));
            }
        }
    }

    /// However the numbered copy counts, an extra of another copy is
    /// never guessed by its row; one of the numbered copy is exactly
    /// where its row is its address.
    #[test]
    fn only_the_numbered_copys_extras_are_guessed_by_their_row(
        n in 2u32..20,
        at in proptest::option::of(1u32..19),
        by_row in any::<bool>(),
        settled in any::<bool>(),
    ) {
        let at = at.filter(|at| *at < n);
        let standard = listing(n, at);
        let uncensored = listing(n, at);
        let copy = |kind, key: &str, episodes| crate::commands::listing_picked::CopyRead {
            kind: Some(kind),
            key: key.to_string(),
            title: "A Show",
            episodes,
            unread_past: None,
        };
        let mut read = Listing::read(&Picked {
            provider: crate::scraper::provider::ProviderId::Hianime,
            copies: vec![
                copy(VersionKind::Standard, "hianime:a-1", &standard),
                copy(VersionKind::Uncensored, "hianime:a-2", &uncensored),
            ],
            unread_past: None,
            rows: Vec::new(),
        });
        if settled && at.is_some() {
            read.alignment = if by_row {
                Alignment::Misaligned {
                    by_row: vec![("a.invalid".to_string(), "sub".to_string())],
                }
            } else {
                Alignment::Aligned
            };
        }
        let numbered = read.numbered().expect("numbered").clone();
        for extra in &numbered.extras {
            prop_assert_eq!(read.guessed_by_its_row(&numbered.key, extra), read.by_its_row(extra));
        }
        for extra in &read.copies[1].extras {
            prop_assert!(!read.guessed_by_its_row("hianime:a-2", extra));
        }
    }
}

/// A hearing of `run` from `start` to `start + len`.
fn hearing(run: u64, start: u64, len: u64) -> crate::commands::listing_tags::Hearing {
    crate::commands::listing_tags::Hearing {
        run,
        start,
        at: start + len,
    }
}

proptest! {
    /// A listing read over the one kept replaces it unless it was heard
    /// wholly before it, in the same run, and is kept with its own
    /// hearing: what is kept is the read's listing, so it is that read
    /// a later one is ordered against.
    #[test]
    fn a_listing_replaces_the_kept_one_unless_heard_wholly_before_it(
        stored in proptest::option::of((1u64..3, 0u64..50, 0u64..20)),
        new in proptest::option::of((1u64..3, 0u64..50, 0u64..20)),
        before_keys in proptest::collection::btree_set(0u8..6, 1..4),
        read_keys in proptest::collection::btree_set(0u8..6, 1..4),
    ) {
        let key = |k: u8| format!("hianime:show-{k}");
        let stored = stored.map(|(run, start, len)| hearing(run, start, len));
        let new = new.map(|(run, start, len)| hearing(run, start, len));
        let before = Listing {
            copies: before_keys.iter().map(|k| copy(key(*k))).collect(),
            heard: stored,
            ..Listing::default()
        };
        let read = Listing {
            copies: read_keys.iter().map(|k| copy(key(*k))).collect(),
            ..Listing::default()
        };
        let older = matches!(
            (new, stored),
            (Some(n), Some(s)) if n.run == s.run && n.at <= s.start && n.start < s.at
        );
        let kept = read.clone().over(new, Some(&before));
        prop_assert_eq!(kept.is_none(), older);
        if let Some(kept) = kept {
            prop_assert_eq!(&kept.copies, &read.copies);
            prop_assert_eq!(kept.heard.is_some(), new.is_some());
            prop_assert_eq!(kept.heard, new);
        }
        // Nothing kept: whatever is read is kept, with its hearing.
        let first = read.clone().over(new, None).expect("kept");
        prop_assert_eq!(first.heard, new);
    }
}

proptest! {
    /// A current read's rows are always kept. An older read's are kept
    /// only when they are rows, for an episode its copy in the kept
    /// listing lists at the row they were read for.
    #[test]
    fn an_older_reads_rows_are_kept_only_where_the_kept_listing_gives_their_row(
        listed in proptest::collection::vec((1u32..8, 1u32..8), 0..6),
        slot in 1u32..8,
        label in 1u32..8,
        rows in 0usize..3,
        same_copy in any::<bool>(),
    ) {
        let listed: Vec<(u32, String)> = listed.into_iter().map(|(s, l)| (s, l.to_string())).collect();
        let kept = Listing {
            copies: vec![Copy { listed: listed.clone(), ..copy("hianime:a".to_string()) }],
            ..Listing::default()
        };
        let episode = Episode {
            slot,
            rows: (0..rows)
                .map(|i| Row { mode: "sub".to_string(), name: "HD-1".to_string(), embed_url: format!("https://a.invalid/{i}") })
                .collect(),
        };
        let key = if same_copy { "hianime:a" } else { "hianime:b" };
        let label = label.to_string();
        prop_assert!(kept.takes_rows(true, key, &label, &episode));
        let there = same_copy && listed.iter().any(|(s, l)| *s == slot && *l == label);
        prop_assert_eq!(kept.takes_rows(false, key, &label, &episode), rows > 0 && there);
    }
}
