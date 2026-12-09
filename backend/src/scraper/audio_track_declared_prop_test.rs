//! Properties of what a dub file's master declares, over masters built
//! from arbitrary audio renditions: the three answers each have their
//! shape, and the declaration agrees with the track a dub play starts
//! on.

use super::*;
use proptest::prelude::*;

/// A rendition's `LANGUAGE`: absent, Japanese in each spelling the
/// reader knows, another language, or a tag that names none.
fn language() -> impl Strategy<Value = Option<&'static str>> {
    proptest::sample::select(vec![
        None,
        Some("ja"),
        Some("jpn"),
        Some("ja-JP"),
        Some("en"),
        Some("eng"),
        Some("es-419"),
        Some("pt-BR"),
        Some("und"),
    ])
}

/// A rendition's `NAME`.
fn name() -> impl Strategy<Value = &'static str> {
    proptest::sample::select(vec!["Japanese", "English", "Main", "Track"])
}

/// A rendition: its group (one of two), its `LANGUAGE` and its `NAME`.
fn rendition() -> impl Strategy<Value = (bool, Option<&'static str>, &'static str)> {
    (any::<bool>(), language(), name())
}

/// The master text for `renditions`, with one variant naming the
/// first group.
fn master(renditions: &[(bool, Option<&str>, &str)]) -> String {
    let mut text = String::from("#EXTM3U\n");
    for (i, (second, language, name)) in renditions.iter().enumerate() {
        let group = if *second { "b" } else { "a" };
        let language = language.map_or(String::new(), |l| format!(",LANGUAGE=\"{l}\""));
        text.push_str(&format!(
            "#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID=\"{group}\",NAME=\"{name}\"{language},URI=\"r{i}.m3u8\"\n"
        ));
    }
    text.push_str("#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=640x360,AUDIO=\"a\"\nv.m3u8\n");
    text
}

/// Whether the reader takes a rendition with `language` and `name` to
/// be in Japanese.
fn japanese(language: Option<&str>, name: &str) -> bool {
    match language {
        Some(l) if l != "und" => l.starts_with("ja") || l == "jpn",
        _ => name == "Japanese",
    }
}

proptest! {
    #[test]
    fn no_audio_rendition_is_silent(variants in 1usize..4) {
        let mut text = String::from("#EXTM3U\n");
        for i in 0..variants {
            text.push_str(&format!("#EXT-X-STREAM-INF:BANDWIDTH={},RESOLUTION=640x{}\nv{i}.m3u8\n", 1000 + i, 360 + i));
        }
        prop_assert_eq!(dub_declared(text.as_bytes()), Declared::Silent);
    }

    #[test]
    fn the_answer_is_no_exactly_when_every_rendition_is_japanese(
        renditions in proptest::collection::vec(rendition(), 1..6)
    ) {
        let all_japanese = renditions.iter().all(|(_, l, n)| japanese(*l, n));
        let declared = dub_declared(master(&renditions).as_bytes());
        prop_assert_eq!(declared, if all_japanese { Declared::No } else { Declared::Yes });
    }

    #[test]
    fn a_group_a_dub_play_starts_on_a_track_of_declares_a_dub(
        renditions in proptest::collection::vec(rendition(), 2..6)
    ) {
        let text = master(&renditions);
        let alternatives = m3u8_rs::parse_master_playlist_res(text.as_bytes())
            .expect("a master")
            .alternatives;
        let starts = super::super::audio_groups(&alternatives)
            .iter()
            .any(|members| super::super::starting_in(&alternatives, members, super::super::Wanted::Dubbed).is_some());
        if starts {
            prop_assert_eq!(dub_declared(text.as_bytes()), Declared::Yes);
        }
    }

    #[test]
    fn appending_a_rendition_in_another_language_makes_any_master_declare_a_dub(
        renditions in proptest::collection::vec(rendition(), 0..5),
        other in proptest::sample::select(vec!["en", "es-419", "de", "pt-BR"]),
    ) {
        let mut renditions = renditions;
        renditions.push((false, Some(other), "Dub"));
        prop_assert_eq!(dub_declared(master(&renditions).as_bytes()), Declared::Yes);
    }
}
