//! Properties of how hianime's memory guesses an address and decides
//! what it is asked first.

use proptest::prelude::*;

use super::memory::{Episode, Row};
use super::*;
use crate::sources::{Audio, Budget, Captions, Filing};

fn any_mode() -> impl Strategy<Value = String> {
    prop_oneof![Just("sub".to_string()), Just("dub".to_string())]
}

/// A row of an episode at `slot`: a numbered address naming its own
/// row, one naming another, or an address that names no number.
fn row_at(slot: u32) -> impl Strategy<Value = Row> {
    (0u8..3, 1u32..40, any_mode()).prop_map(move |(kind, other, mode)| {
        let embed_url = match kind {
            0 => format!("https://a.invalid/stream/mal/9/{slot}/{mode}"),
            1 => format!("https://a.invalid/stream/mal/9/{other}/{mode}"),
            _ => format!("https://b.invalid/e/{other}"),
        };
        Row {
            mode,
            name: "HD-1".to_string(),
            embed_url,
        }
    })
}

fn remembered() -> impl Strategy<Value = Vec<(String, Episode)>> {
    proptest::collection::vec(
        (1u32..40).prop_flat_map(|slot| {
            proptest::collection::vec(row_at(slot), 0..4)
                .prop_map(move |rows| (slot.to_string(), Episode { slot, rows }))
        }),
        0..6,
    )
}

fn show(count: Option<u32>) -> ShowQuery {
    ShowQuery {
        kitsu_id: "1".to_string(),
        title: "A Show".to_string(),
        aliases: Vec::new(),
        mal_id: Some(9),
        episode_count: count,
        year: None,
        subtype: None,
        status: None,
        filing: Filing::Unread,
        episodes: Vec::new(),
    }
}

fn ask(episode: String, version: Option<String>) -> EpisodeAsk {
    EpisodeAsk {
        episode,
        audio: Audio::Sub,
        quality: "best".to_string(),
        version,
        captions: Captions::default(),
        budget: Budget::default(),
    }
}

proptest! {
    /// Every guess names the row asked for at the numbered address, in
    /// the audio asked, once; each comes from a remembered row in that
    /// audio that names its own episode's row; and with no such row
    /// there is no guess.
    #[test]
    fn guesses_come_only_from_rows_naming_their_own_row(
        episodes in remembered(),
        mode in any_mode(),
        slot in 1u32..40,
    ) {
        let urls = by_row(&episodes, &mode, slot, |_| true);
        let mut once = urls.clone();
        once.dedup();
        prop_assert_eq!(once.len(), urls.len());
        let sources: Vec<&Row> = episodes
            .iter()
            .flat_map(|(_, episode)| {
                episode.rows.iter().filter(move |row| {
                    numbered(&row.embed_url).is_some_and(|(_, n)| n == episode.slot)
                })
            })
            .filter(|row| row.mode == mode)
            .collect();
        prop_assert_eq!(urls.is_empty(), sources.is_empty());
        for url in &urls {
            prop_assert_eq!(numbered(url).map(|(_, n)| n), Some(slot));
            let in_mode = format!("/{mode}");
            prop_assert!(url.ends_with(&in_mode));
        }
        // Only a row counting by row is guessed from: none, no guess.
        prop_assert!(by_row(&episodes, &mode, slot, |_| false).is_empty());
    }

    /// A whole episode within the count, asked of the numbered or the
    /// standard copy, goes to hianime's site first, as does any whole
    /// episode of a show whose count is unknown.
    #[test]
    fn a_numbered_episode_within_the_count_goes_to_the_site_first(
        count in proptest::option::of(1u32..60),
        n in 1u32..60,
        standard in any::<bool>(),
    ) {
        let n = count.map_or(n, |count| n.min(count));
        let version = standard.then(|| "standard".to_string());
        prop_assert!(!asked_first(&show(count), &ask(n.to_string(), version)));
    }

    /// What only the list knows goes to the memory first: an extra, an
    /// episode past a known count, and anything of another copy.
    #[test]
    fn what_only_the_list_knows_goes_to_the_memory_first(
        count in 1u32..60,
        n in 1u32..60,
        past in 1u32..10,
        version in proptest::option::of(Just("standard".to_string())),
    ) {
        let show = show(Some(count));
        let extra = format!("{n}.5");
        prop_assert!(asked_first(&show, &ask(extra, version.clone())));
        prop_assert!(asked_first(&show, &ask((count + past).to_string(), version)));
        prop_assert!(asked_first(&show, &ask(n.to_string(), Some("uncensored".to_string()))));
    }

    /// An extra is guessable elsewhere exactly when an audio other than
    /// the one asked, not known gone, has a guess that reads; what the
    /// asked audio's own rows say never changes the answer.
    #[test]
    fn guessable_elsewhere_is_another_audios_readable_guess(
        episodes in remembered(),
        mode in any_mode(),
        slot in 1u32..40,
        gone_sub in any::<bool>(),
        gone_dub in any::<bool>(),
        reads in prop_oneof![Just("a.invalid"), Just("b.invalid")],
        counting in proptest::option::of(any_mode()),
    ) {
        let gone = |audio: &str| (audio == "sub" && gone_sub) || (audio == "dub" && gone_dub);
        let read = |url: &str| url.contains(reads);
        // Counting by row in one audio only, or in every one.
        let counts = |row: &Row| counting.as_ref().is_none_or(|audio| *audio == row.mode);
        let expected = ["sub", "dub"].iter().any(|other| {
            *other != mode
                && !gone(other)
                && by_row(&episodes, other, slot, counts).iter().any(|url| read(url))
        });
        prop_assert_eq!(guessable_elsewhere(&episodes, &mode, slot, gone, read, counts), expected);
        let without_asked: Vec<(String, Episode)> = episodes
            .iter()
            .map(|(label, episode)| {
                let rows = episode.rows.iter().filter(|row| row.mode != mode).cloned().collect();
                (label.clone(), Episode { slot: episode.slot, rows })
            })
            .collect();
        prop_assert_eq!(
            guessable_elsewhere(&without_asked, &mode, slot, gone, read, counts),
            expected
        );
    }

    /// A copy's label names its kind, and nothing else names one.
    #[test]
    fn a_label_names_the_kind_it_spells(label in "[a-z]{0,12}") {
        for kind in [VersionKind::Standard, VersionKind::Uncensored] {
            prop_assert_eq!(kind_of(Some(kind.as_str())), Some(kind));
        }
        let named = kind_of(Some(&label));
        prop_assert_eq!(named.map(VersionKind::as_str), named.map(|_| label.as_str()));
        prop_assert_eq!(kind_of(None), None);
    }
}

proptest! {
    /// However many remembered addresses never answer, each is asked
    /// within what the memory has left, and the last is still left a
    /// share of it: no fewer than its even part of the memory's time or
    /// of a whole chain's worth, whichever is less.
    #[test]
    fn addresses_that_never_answer_leave_the_last_its_share(
        n in 1usize..8,
        millis in 0u64..60_000,
    ) {
        use std::time::Duration;
        use crate::scraper::embed_hosts::servers::chain_reserve;
        use crate::scraper::embed_hosts::SERVER_ATTEMPT_BUDGET;
        let total = Duration::from_millis(millis);
        let caps = fetch::windows_for(n, total);
        let mut left = total;
        for i in 0..n - 1 {
            let window = fetch::window(&caps, i, n, left);
            prop_assert!(window <= left, "address {i}: {window:?} of {left:?}");
            left -= window;
        }
        prop_assert_eq!(fetch::window(&caps, n - 1, n, left), left);
        let share = total.min(chain_reserve(SERVER_ATTEMPT_BUDGET)) / u32::try_from(n).expect("few");
        prop_assert!(left >= share, "the last has {left:?}, under {share:?}");
    }
}
