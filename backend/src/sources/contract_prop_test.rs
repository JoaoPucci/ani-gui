//! Property coverage for the contract's pure readings: the audio a
//! mode names, the number an ask names, and the languages a served
//! stream lists.

use super::*;
use crate::scraper::provider::SubtitleTrack;
use proptest::prelude::*;

fn audio() -> impl Strategy<Value = Audio> {
    prop_oneof![Just(Audio::Sub), Just(Audio::Dub)]
}

proptest! {
    /// An audio's mode names that audio again, and no other text
    /// names one.
    #[test]
    fn a_mode_names_an_audio_exactly_when_it_is_one_of_the_two(
        audio in audio(),
        text in "\\PC{0,8}",
    ) {
        prop_assert_eq!(Audio::for_mode(audio.mode()), Some(audio));
        let named = Audio::for_mode(&text);
        prop_assert_eq!(named.is_some(), text == "sub" || text == "dub", "{:?}", text);
        if let Some(named) = named {
            prop_assert_eq!(named.mode(), text);
        }
    }

    /// Every episode number from 1 up, written in digits, is the
    /// number the ask names, with or without zeros ahead of it.
    #[test]
    fn a_number_written_in_digits_is_the_number_asked(
        number in 1u32..=u32::MAX,
        zeros in 0usize..3,
    ) {
        let ask = EpisodeAsk {
            episode: format!("{}{number}", "0".repeat(zeros)),
            audio: Audio::Sub,
            quality: "best".to_string(),
            version: None,
            captions: crate::sources::contract::Captions::default(),
            budget: crate::sources::contract::Budget::default(),
        };
        prop_assert_eq!(ask.number(), Some(number));
    }

    /// Anything that is not digits alone names no number: an extra's
    /// label, a sign, a space, a digit of another script.
    #[test]
    fn a_label_that_is_not_digits_alone_names_no_number(
        label in "\\PC{0,10}",
    ) {
        let ask = EpisodeAsk {
            episode: label.clone(),
            audio: Audio::Dub,
            quality: "best".to_string(),
            version: None,
            captions: crate::sources::contract::Captions::default(),
            budget: crate::sources::contract::Budget::default(),
        };
        let digits_alone = !label.is_empty() && label.bytes().all(|b| b.is_ascii_digit());
        if !digits_alone {
            prop_assert_eq!(ask.number(), None, "{:?}", label);
        }
        if let Some(number) = ask.number() {
            prop_assert!(number >= 1);
        }
    }

    /// The subtitle languages are the tracks' languages: each
    /// language a track carries appears once, at the place it was
    /// first listed, and nothing else appears.
    #[test]
    fn the_subtitle_languages_are_the_tracks_languages_once_each_in_listed_order(
        listed in proptest::collection::vec("[a-z]{2,3}", 0..12),
    ) {
        let served = Served {
            stream: ResolvedStream {
                url: "https://cdn.example/master.m3u8".to_string(),
                referer: None,
                subtitles: listed
                    .iter()
                    .map(|lang| SubtitleTrack {
                        lang: lang.clone(),
                        label: lang.clone(),
                        default: false,
                        url: format!("https://cdn.example/{lang}.vtt"),
                    })
                    .collect(),
            },
            length_secs: None,
            audio_languages: Vec::new(),
        };
        let mut expected: Vec<&str> = Vec::new();
        for lang in &listed {
            if !expected.contains(&lang.as_str()) {
                expected.push(lang);
            }
        }
        prop_assert_eq!(served.subtitle_languages(), expected);
    }
    /// A survey holds something unless its reach was read and is
    /// zero and it lists no extra.
    #[test]
    fn a_survey_holds_nothing_only_when_read_through_and_empty(
        reach in proptest::option::of(0u32..40),
        extras in proptest::collection::vec("[0-9]{1,3}\\.5", 0..3),
    ) {
        let survey = Survey { reach, extras: extras.clone(), versions: Vec::new() };
        let empty = reach == Some(0) && extras.is_empty();
        prop_assert_eq!(survey.holds_anything(), !empty);
    }
}

fn languages() -> impl Strategy<Value = Vec<String>> {
    prop::collection::vec(
        prop::sample::select(vec!["en", "es-419", "pt-BR", "ru", "ja", "", "x"])
            .prop_map(str::to_string),
        0..5,
    )
}

fn captions() -> impl Strategy<Value = Captions> {
    (
        prop::option::of(prop::sample::select(vec!["en", "pt-BR", "ja", "off", "x"])),
        prop::sample::select(vec!["en", "es-419", "ru", ""]),
    )
        .prop_map(|(remembered, locale)| Captions {
            remembered: remembered.map(str::to_string),
            locale: locale.to_string(),
        })
}

proptest! {
    /// A note's languages are read as the tracks they were noted of.
    #[test]
    fn a_noted_list_is_read_as_its_tracks(captions in captions(), languages in languages()) {
        let tracks: Vec<SubtitleTrack> = languages
            .iter()
            .map(|lang| SubtitleTrack {
                lang: lang.clone(),
                label: String::new(),
                default: false,
                url: String::new(),
            })
            .collect();
        prop_assert_eq!(captions.found_among(&languages), captions.found_in(&tracks));
    }

    /// Subtitles switched off name no language: the app's language is
    /// the one wanted, as when nothing was picked.
    #[test]
    fn off_is_no_language_picked(locale in "(en|ru|es-419|)", languages in languages()) {
        let off = Captions { remembered: Some("off".into()), locale: locale.clone() };
        let none = Captions { remembered: None, locale };
        prop_assert_eq!(off.found_among(&languages), none.found_among(&languages));
    }
}
