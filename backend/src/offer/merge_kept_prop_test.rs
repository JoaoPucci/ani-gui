//! Properties of an answer with what sources that cannot be asked can
//! still play.

use proptest::prelude::*;

use super::*;
use crate::offer::merge::{merge, Asked, Facts, Holdings, SourceView, Standing};
use crate::sources::{Ceiling, Version};

fn label() -> impl Strategy<Value = String> {
    prop_oneof![
        (0u32..30, 1u32..10).prop_map(|(n, t)| format!("{n}.{t}")),
        Just("special".to_string()),
    ]
}

fn version() -> impl Strategy<Value = Version> {
    (0u8..4, any::<bool>()).prop_map(|(k, heard)| Version {
        label: format!("copy-{k}"),
        key: format!("list:show-{k}"),
        in_audio: heard.then_some(true),
    })
}

fn kept() -> impl Strategy<Value = KeptPlayable> {
    (
        proptest::collection::vec(label(), 0..4),
        proptest::collection::vec(version(), 0..3),
    )
        .prop_map(|(extras, versions)| KeptPlayable { extras, versions })
}

/// An answer merged from one source that can be asked, holding
/// `reach` with `extras` and `versions`, or nothing.
fn offer() -> impl Strategy<Value = ShowOffer> {
    (
        proptest::option::of(1u32..20),
        proptest::collection::vec(label(), 0..3),
        proptest::collection::vec(version(), 0..3),
    )
        .prop_map(|(reach, extras, versions)| {
            let views: Vec<SourceView> = reach
                .map(|reach| SourceView {
                    standing: Standing::Usable,
                    facts: Facts::Carried(Holdings {
                        reach: Some(reach),
                        extras,
                        versions,
                        ..Holdings::default()
                    }),
                    pending: false,
                })
                .into_iter()
                .collect();
            merge(
                &Asked {
                    ceiling: Ceiling::Count(20),
                },
                &views,
            )
        })
}

proptest! {
    /// What was offered stays offered; every kept extra is offered,
    /// once, in the order extras are offered in; and the answer can be
    /// played once any extra is kept.
    #[test]
    fn kept_extras_add_to_what_is_offered(offer in offer(), kept in proptest::collection::vec(kept(), 0..3)) {
        let with = with_kept(offer.clone(), &kept);
        for extra in &offer.extra_episodes {
            prop_assert!(with.extra_episodes.contains(extra));
        }
        for extra in kept.iter().flat_map(|k| &k.extras) {
            prop_assert!(with.extra_episodes.contains(extra));
        }
        let mut seen = with.extra_episodes.clone();
        seen.dedup();
        prop_assert_eq!(seen.len(), with.extra_episodes.len());
        let again = with_kept(with.clone(), &[KeptPlayable {
            extras: with.extra_episodes.clone(),
            versions: Vec::new(),
        }]);
        prop_assert_eq!(&again.extra_episodes, &with.extra_episodes);
        let any_kept = kept.iter().any(|k| !k.extras.is_empty());
        prop_assert_eq!(with.available, offer.available || any_kept);
        if with.available {
            prop_assert_eq!(with.unsettled, None);
        }
        prop_assert_eq!(with.episode_count, offer.episode_count);
        prop_assert_eq!(&with.withheld, &offer.withheld);
    }

    /// Copies are added only to an answer that can be played, each
    /// address once, after the ones already offered.
    #[test]
    fn kept_copies_add_each_address_once(offer in offer(), kept in proptest::collection::vec(kept(), 0..3)) {
        let with = with_kept(offer.clone(), &kept);
        prop_assert_eq!(&with.versions[..offer.versions.len()], &offer.versions[..]);
        if !with.available {
            prop_assert_eq!(&with.versions, &offer.versions);
        } else {
            for version in kept.iter().flat_map(|k| &k.versions) {
                prop_assert!(with.versions.iter().any(|v| v.show_key == version.key));
            }
            let added = &with.versions[offer.versions.len()..];
            for (i, version) in added.iter().enumerate() {
                prop_assert!(!offer.versions.iter().any(|v| v.show_key == version.show_key));
                prop_assert!(!added[..i].iter().any(|v| v.show_key == version.show_key));
            }
        }
    }

    /// Nothing kept is no change at all.
    #[test]
    fn nothing_kept_is_no_change(offer in offer()) {
        prop_assert_eq!(with_kept(offer.clone(), &[]), offer.clone());
        prop_assert_eq!(with_kept(offer.clone(), &[KeptPlayable::default()]), offer);
    }
}
