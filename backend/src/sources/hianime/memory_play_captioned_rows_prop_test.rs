//! Where rows holding no file with a language are kept: one place per
//! show, copy, episode, audio and language wanted, under the family's
//! prefix and the source's name, so no two of them share a key.

use proptest::prelude::*;

use super::none_key;
use crate::sources::{Audio, Budget, Captions, EpisodeAsk};

/// What a key is made of: Kitsu id, copy key, episode label, whether
/// the audio is the dub, the language last picked (if one was) and the
/// app's language.
type Parts = (String, String, String, bool, Option<String>, String);

fn parts() -> impl Strategy<Value = Parts> {
    (
        "[0-9]{1,3}",
        "[a-z]{1,3}",
        "[0-9]{1,2}(\\.5)?",
        any::<bool>(),
        proptest::option::of("[a-z]{2}(-[A-Z]{2})?|off"),
        "([a-z]{2}(-[A-Z]{2})?)?",
    )
}

fn key_of((kitsu, copy, label, dub, remembered, locale): &Parts) -> String {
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
    none_key(kitsu, (copy, label), &ask)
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
