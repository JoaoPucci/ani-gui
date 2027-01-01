//! Properties of the audio-track rule over arbitrary groups of
//! renditions: which one each group starts on, what else it touches,
//! and that the hint a tool is given names the rendition the rewrite
//! marks.

use super::*;
use proptest::prelude::*;

/// A rendition's `LANGUAGE`: absent, a language the rule singles out,
/// another language, a tag naming none, or text no tag is shaped like.
fn language() -> impl Strategy<Value = Option<String>> {
    proptest::sample::select(vec![
        None,
        Some("ja"),
        Some("jpn"),
        Some("ja-JP"),
        Some("en"),
        Some("eng"),
        Some("en-US"),
        Some("es"),
        Some("pt-BR"),
        Some("und"),
        Some("x y"),
    ])
    .prop_map(|l| l.map(str::to_string))
}

/// A rendition's `NAME`: a language name the reader knows, or one it
/// does not.
fn name() -> impl Strategy<Value = String> {
    proptest::sample::select(vec![
        "Japanese",
        "English",
        "Spanish",
        "Track",
        "Main",
        "日本語",
    ])
    .prop_map(str::to_string)
}

fn rendition() -> impl Strategy<Value = AlternativeMedia> {
    (
        proptest::sample::select(vec!["aac", "ec3"]),
        language(),
        name(),
        any::<bool>(),
        any::<bool>(),
        any::<bool>(),
    )
        .prop_map(
            |(group, language, name, default, autoselect, audio)| AlternativeMedia {
                media_type: if audio {
                    AlternativeMediaType::Audio
                } else {
                    AlternativeMediaType::Subtitles
                },
                uri: Some(format!("{name}.m3u8")),
                group_id: group.to_string(),
                language,
                name,
                default,
                autoselect,
                ..AlternativeMedia::default()
            },
        )
}

/// A rendition as [`rendition`] draws it, or the same one with no
/// playlist of its own, which rides in the variants.
fn rendition_maybe_unaddressed() -> impl Strategy<Value = AlternativeMedia> {
    (rendition(), any::<bool>()).prop_map(|(mut r, addressed)| {
        if !addressed {
            r.uri = None;
        }
        r
    })
}

fn wanted() -> impl Strategy<Value = Wanted> {
    prop_oneof![Just(Wanted::Original), Just(Wanted::Dubbed)]
}

/// Whether `spoken` matches what `wanted` asks of the rendition the
/// play starts on.
fn fits(spoken: Option<&str>, wanted: Wanted) -> bool {
    match wanted {
        Wanted::Original => spoken == Some("ja"),
        Wanted::Dubbed => spoken.is_some_and(|l| l != "ja"),
    }
}

/// Serialize `alternatives` as the audio lines of a master with one
/// variant.
fn master_of(alternatives: &[AlternativeMedia]) -> Vec<u8> {
    let playlist = m3u8_rs::MasterPlaylist {
        alternatives: alternatives.to_vec(),
        variants: vec![m3u8_rs::VariantStream {
            uri: "v.m3u8".into(),
            bandwidth: 1,
            audio: Some("aac".into()),
            ..m3u8_rs::VariantStream::default()
        }],
        ..m3u8_rs::MasterPlaylist::default()
    };
    let mut out = Vec::new();
    playlist.write_to(&mut out).expect("serializes");
    out
}

proptest! {
    /// A group the rule decides has exactly one default afterwards, it
    /// is autoselect, and it is in the language the mode asks for —
    /// the English one for a dub whenever the group has one.
    #[test]
    fn a_decided_group_starts_on_one_rendition_in_the_wanted_language(
        alts in proptest::collection::vec(rendition(), 0..7),
        wanted in wanted(),
    ) {
        let mut after = alts.clone();
        start_on(&mut after, wanted);
        for members in audio_groups(&alts) {
            let group: Vec<&AlternativeMedia> = members.iter().map(|&i| &alts[i]).collect();
            let Some(k) = starting(&group, wanted) else {
                for &i in &members {
                    prop_assert_eq!(&after[i], &alts[i]);
                }
                continue;
            };
            prop_assert!(members.len() >= 2);
            let defaults: Vec<usize> = members.iter().copied().filter(|&i| after[i].default).collect();
            prop_assert_eq!(defaults, vec![members[k]]);
            prop_assert!(after[members[k]].autoselect);
            let languages: Vec<Option<String>> = group.iter().map(|r| spoken(r)).collect();
            prop_assert!(fits(languages[k].as_deref(), wanted));
            if wanted == Wanted::Dubbed && languages.iter().any(|l| l.as_deref() == Some("en")) {
                prop_assert_eq!(languages[k].as_deref(), Some("en"));
            }
            // The first that fits: nothing before it fits as well.
            let first = match wanted {
                Wanted::Dubbed if languages.iter().any(|l| l.as_deref() == Some("en")) => {
                    languages.iter().position(|l| l.as_deref() == Some("en"))
                }
                _ => languages.iter().position(|l| fits(l.as_deref(), wanted)),
            };
            prop_assert_eq!(first, Some(k));
        }
    }

    /// A group with nothing in the wanted language, or with a single
    /// rendition, is not decided.
    #[test]
    fn a_group_without_a_fit_is_not_decided(
        alts in proptest::collection::vec(rendition(), 0..7),
        wanted in wanted(),
    ) {
        for members in audio_groups(&alts) {
            let group: Vec<&AlternativeMedia> = members.iter().map(|&i| &alts[i]).collect();
            let any_fit = group.iter().any(|r| fits(spoken(r).as_deref(), wanted));
            if group.len() < 2 || !any_fit {
                prop_assert_eq!(starting(&group, wanted), None);
            } else {
                prop_assert!(starting(&group, wanted).is_some());
            }
        }
    }

    /// The rule changes nothing but the flags, keeps every alternative
    /// in place, touches no subtitle, and running it twice is running
    /// it once.
    #[test]
    fn only_audio_flags_move_and_twice_is_once(
        alts in proptest::collection::vec(rendition(), 0..7),
        wanted in wanted(),
    ) {
        let mut once = alts.clone();
        start_on(&mut once, wanted);
        prop_assert_eq!(once.len(), alts.len());
        for (b, a) in alts.iter().zip(&once) {
            let mut flags_back = a.clone();
            flags_back.default = b.default;
            flags_back.autoselect = b.autoselect;
            prop_assert_eq!(&flags_back, b);
            if b.media_type != AlternativeMediaType::Audio {
                prop_assert_eq!(a, b);
            }
        }
        let mut twice = once.clone();
        start_on(&mut twice, wanted);
        prop_assert_eq!(twice, once);
    }

    /// The hint names the language of the rendition the rewrite makes
    /// the default in the first group it decides, and lists every
    /// other plainly tagged audio language of the master, in any group,
    /// never its own.
    #[test]
    fn the_hint_names_what_the_rewrite_marks(
        alts in proptest::collection::vec(rendition(), 0..7),
        wanted in wanted(),
    ) {
        let audio_only: Vec<AlternativeMedia> =
            alts.into_iter().filter(|a| a.media_type == AlternativeMediaType::Audio).collect();
        let master = master_of(&audio_only);
        let parsed = m3u8_rs::parse_master_playlist_res(&master).expect("parses").alternatives;
        let Some(h) = hint(&master, wanted) else {
            return Ok(());
        };
        let mut after = parsed.clone();
        start_on(&mut after, wanted);
        let first_decided = audio_groups(&parsed).into_iter().find(|members| {
            let group: Vec<&AlternativeMedia> = members.iter().map(|&i| &parsed[i]).collect();
            starting(&group, wanted).is_some()
        });
        let members = first_decided.expect("a hint comes from a decided group");
        let marked = members.iter().copied().find(|&i| after[i].default).expect("a default");
        prop_assert_eq!(parsed[marked].language.as_deref(), Some(h.language.as_str()));
        prop_assert!(!h.others.contains(&h.language));
        prop_assert!(members.contains(&marked));
        for other in &parsed {
            if let Some(l) = other
                .language
                .as_deref()
                .filter(|l| *l != "x y" && !l.eq_ignore_ascii_case(&h.language))
            {
                prop_assert!(h.others.iter().any(|o| o == l), "{l} missing from {h:?}");
            }
        }
    }

    /// The hint covers every rendition exactly when each audio rendition
    /// has a playlist of its own and a `LANGUAGE` shaped like a tag (in
    /// this draw, anything but none and "x y"). When it does, each audio
    /// rendition is in the hinted language or among the others, so a
    /// tool that drops the others keeps one in the hinted language.
    #[test]
    fn the_hint_covers_all_exactly_when_every_audio_is_in_a_drops_reach(
        alts in proptest::collection::vec(rendition_maybe_unaddressed(), 0..7),
        wanted in wanted(),
    ) {
        let master = master_of(&alts);
        let parsed = m3u8_rs::parse_master_playlist_res(&master).expect("parses").alternatives;
        let Some(h) = hint(&master, wanted) else {
            return Ok(());
        };
        let audio: Vec<&AlternativeMedia> = parsed
            .iter()
            .filter(|a| a.media_type == AlternativeMediaType::Audio)
            .collect();
        let reachable = audio.iter().all(|a| {
            a.uri.is_some() && a.language.as_deref().is_some_and(|l| l != "x y")
        });
        prop_assert_eq!(h.covers_all, reachable, "{:?}", h);
        if h.covers_all {
            for a in &audio {
                let l = a.language.as_deref().expect("a language");
                prop_assert!(
                    l.eq_ignore_ascii_case(&h.language) || h.others.iter().any(|o| o == l),
                    "{l} out of reach of {h:?}"
                );
            }
        }
    }
}
