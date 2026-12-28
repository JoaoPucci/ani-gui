//! Where rows holding no file with a language are kept: one place per
//! show, copy, episode, audio, language wanted and set of rows, under
//! the family's prefix and the source's name, so no two of them share a
//! key.

use proptest::prelude::*;

use super::none_key;
use crate::sources::{Audio, Budget, Captions, EpisodeAsk};

/// What a key is made of: Kitsu id, copy key, episode label, whether
/// the audio is the dub, the language last picked (if one was), the
/// app's language, and the rows' pages.
type Parts = (
    String,
    String,
    String,
    bool,
    Option<String>,
    String,
    Vec<String>,
);

fn parts() -> impl Strategy<Value = Parts> {
    (
        "[0-9]{1,3}",
        "[a-z]{1,3}",
        "[0-9]{1,2}(\\.5)?",
        any::<bool>(),
        proptest::option::of("[a-z]{2}(-[A-Z]{2})?|off"),
        "([a-z]{2}(-[A-Z]{2})?)?",
        prop::collection::vec("https://host\\.test/stream/[0-9]{1,2}", 1..4),
    )
}

fn key_of((kitsu, copy, label, dub, remembered, locale, pages): &Parts) -> String {
    let ask = EpisodeAsk {
        episode: label.clone(),
        audio: if *dub { Audio::Dub } else { Audio::Sub },
        quality: "best".to_string(),
        version: None,
        captions: Captions {
            remembered: remembered.clone(),
            locale: locale.clone(),
        },
        budget: Budget::default(),
    };
    none_key(kitsu, (copy, label), &ask, pages)
}

proptest! {
    #[test]
    fn each_episode_audio_and_language_has_a_key_of_its_own(a in parts(), b in parts()) {
        let (key_a, key_b) = (key_of(&a), key_of(&b));
        let prefix = format!(
            "{}{}:",
            crate::cache::families::SOURCE_CAPTIONS_NONE,
            crate::sources::SourceId::Hianime.label()
        );
        prop_assert!(key_a.starts_with(&prefix), "{}", key_a);
        prop_assert_eq!(key_a == key_b, a == b, "{} / {}", key_a, key_b);
    }
}
