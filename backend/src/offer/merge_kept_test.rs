//! An answer with what sources that cannot be asked can still play.

use super::*;
use crate::offer::merge::{merge, remarked, Asked, OfferedVersion, Unsettled};
use crate::sources::{Ceiling, Version};

/// Nothing can be played: no source answered.
fn nothing() -> ShowOffer {
    merge(
        &Asked {
            ceiling: Ceiling::Count(12),
        },
        &[],
    )
}

/// Episodes 1 to 12 play, with a recap at 6.5 and one copy offered.
fn twelve() -> ShowOffer {
    remarked(ShowOffer {
        available: true,
        episode_count: Some(12),
        extra_episodes: vec!["6.5".to_string()],
        unsettled: None,
        versions: vec![OfferedVersion {
            kind: "standard".to_string(),
            show_key: "list:a-1".to_string(),
            has_mode: Some(true),
        }],
        ..nothing()
    })
}

fn version(label: &str, key: &str) -> Version {
    Version {
        label: label.to_string(),
        key: key.to_string(),
        in_audio: Some(true),
    }
}

#[test]
fn nothing_kept_leaves_the_answer_as_it_was() {
    assert_eq!(with_kept(twelve(), &[]), twelve());
    assert_eq!(with_kept(twelve(), &[KeptPlayable::default()]), twelve());
    assert_eq!(with_kept(nothing(), &[]), nothing());
}

#[test]
fn a_kept_extra_is_offered_in_the_order_extras_are() {
    let kept = KeptPlayable {
        extras: vec!["12.5".to_string(), "0.5".to_string(), "6.5".to_string()],
        versions: Vec::new(),
    };
    let offer = with_kept(twelve(), &[kept]);
    assert_eq!(offer.extra_episodes, ["0.5", "6.5", "12.5"]);
    assert_ne!(offer.revision, twelve().revision);
}

#[test]
fn a_kept_extra_makes_an_answer_that_had_nothing_playable() {
    assert_eq!(nothing().unsettled, Some(Unsettled::Unanswered));
    let kept = KeptPlayable {
        extras: vec!["12.5".to_string()],
        versions: Vec::new(),
    };
    let offer = with_kept(nothing(), &[kept]);
    assert!(offer.available);
    assert_eq!(offer.unsettled, None);
    assert_eq!(offer.extra_episodes, ["12.5"]);
}

#[test]
fn kept_copies_are_offered_beside_the_ones_offered_once_each() {
    let kept = KeptPlayable {
        extras: Vec::new(),
        versions: vec![
            version("standard", "list:a-1"),
            version("uncensored", "list:a-uncensored-2"),
        ],
    };
    let offer = with_kept(twelve(), &[kept]);
    let keys: Vec<&str> = offer.versions.iter().map(|v| v.show_key.as_str()).collect();
    assert_eq!(keys, ["list:a-1", "list:a-uncensored-2"]);
}

#[test]
fn kept_copies_alone_offer_nothing_while_nothing_plays() {
    let kept = KeptPlayable {
        extras: Vec::new(),
        versions: vec![version("uncensored", "list:a-uncensored-2")],
    };
    assert_eq!(with_kept(nothing(), &[kept]), nothing());
}
