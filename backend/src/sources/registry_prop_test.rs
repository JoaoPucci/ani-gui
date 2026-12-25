//! Property coverage for the registry: labels, the order, and what
//! holds of every descriptor whichever source it is.

use super::*;
use crate::sources::{Addressing, ShowQuery};
use proptest::prelude::*;

/// Every source the registry knows. A source added to the enum
/// without an arm here does not compile, and one added without a
/// place in the list below fails `every_source_has_one_place`.
fn every_source() -> Vec<SourceId> {
    let all = vec![SourceId::Megaplay, SourceId::Zokoanime, SourceId::Hianime];
    for id in &all {
        match id {
            SourceId::Megaplay | SourceId::Zokoanime | SourceId::Hianime => {}
        }
    }
    all
}

fn source() -> impl Strategy<Value = SourceId> {
    proptest::sample::select(every_source())
}

/// A show the catalogue read: alone on its entry when it has a
/// MyAnimeList number, and known to have none otherwise.
fn show(mal_id: Option<u32>) -> impl Strategy<Value = ShowQuery> {
    (
        "[0-9]{1,6}",
        "\\PC{0,16}",
        proptest::option::of(any::<u32>()),
    )
        .prop_map(move |(kitsu_id, title, episode_count)| ShowQuery {
            kitsu_id,
            title,
            aliases: Vec::new(),
            mal_id,
            episode_count,
            year: None,
            subtype: None,
            status: None,
            filing: if mal_id.is_some() {
                crate::sources::Filing::Alone
            } else {
                crate::sources::Filing::NoEntry
            },
            episodes: Vec::new(),
        })
}

#[test]
fn every_source_has_one_place() {
    let mut placed: Vec<usize> = every_source().iter().map(|id| id.position()).collect();
    placed.sort_unstable();
    assert_eq!(placed, (0..ORDER.len()).collect::<Vec<_>>());
    assert_eq!(ORDER.len(), every_source().len());
}

proptest! {
    /// A source's label names that source again and no other, and is
    /// a word a row or a settings file can carry: lower-case ASCII
    /// letters, digits or hyphens.
    #[test]
    fn a_label_names_its_source_and_only_it(id in source(), other in source()) {
        prop_assert_eq!(SourceId::from_label(id.label()), Some(id));
        prop_assert_eq!(id.label() == other.label(), id == other);
        prop_assert!(!id.label().is_empty());
        prop_assert!(
            id.label().bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-'),
            "{}", id.label()
        );
    }

    /// No text names a source but a label, spelled exactly.
    #[test]
    fn only_a_label_names_a_source(text in "\\PC{0,12}") {
        let named = SourceId::from_label(&text);
        let is_label = every_source().iter().any(|id| id.label() == text);
        prop_assert_eq!(named.is_some(), is_label, "{:?}", text);
        if let Some(id) = named {
            prop_assert_eq!(id.label(), text);
        }
    }

    /// A source stands where the order lists it, and its descriptor
    /// is its own.
    #[test]
    fn a_source_stands_where_the_order_lists_it(id in source()) {
        prop_assert_eq!(ORDER.get(id.position()), Some(&id));
        prop_assert_eq!(id.descriptor().id, id);
    }

    /// What holds of every descriptor: it has a name, at least one
    /// site written as a bare host, and it brings numbered episodes.
    #[test]
    fn every_descriptor_names_itself_its_sites_and_brings_episodes(id in source()) {
        let descriptor = id.descriptor();
        prop_assert!(!descriptor.name.trim().is_empty());
        prop_assert!(!descriptor.sites.is_empty());
        for site in descriptor.sites {
            prop_assert!(site.contains('.'), "{}", site);
            prop_assert!(
                site.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'.' || b == b'-'),
                "a bare host, no scheme, path or port: {}", site
            );
            prop_assert!(!site.starts_with('.') && !site.ends_with('.'), "{}", site);
        }
        prop_assert!(descriptor.brings.episodes);
    }

    /// What a source says it brings agrees with how it is addressed.
    /// A source asked by tracker number has no list, so it brings
    /// nothing only a list carries, and of the shows that were read
    /// it is put exactly those with a MyAnimeList number. A source
    /// that says it brings shows without one is put any show.
    #[test]
    fn what_a_source_brings_agrees_with_how_it_is_addressed(
        id in source(),
        mapped in show(Some(16498)),
        unmapped in show(None),
    ) {
        let descriptor = id.descriptor();
        prop_assert!(descriptor.addresses(&mapped));
        prop_assert_eq!(descriptor.addresses(&unmapped), descriptor.brings.unmapped_shows);
        if descriptor.addressing == Addressing::ByTrackerNumber {
            let brings = descriptor.brings;
            prop_assert!(
                !brings.extras && !brings.versions && !brings.unmapped_shows && !brings.guess_settle,
                "{:?} has no list to carry these", id
            );
        }
    }

    /// Every line the registry lists can be written and read back,
    /// and a source's lines are filed under its label.
    #[test]
    fn every_listed_trust_is_well_formed_and_filed_under_its_source(at in any::<proptest::sample::Index>()) {
        let lines = trust_lines();
        let line = at.get(&lines);
        prop_assert!(line.well_formed(), "{line:?}");
        prop_assert!(
            line.source == NAME || SourceId::from_label(line.source).is_some(),
            "{line:?}"
        );
    }
}
