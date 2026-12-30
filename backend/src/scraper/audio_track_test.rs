//! The audio-track rule against the masters two stream hosts served
//! for one dub episode, and against the shapes those masters stand
//! for.

use super::*;

/// megaplay.buzz's master for a dub episode: Japanese is the default.
const JAPANESE_DEFAULT: &str =
    include_str!("../../../tests/fixtures/hls/dual_audio_japanese_default.m3u8");
/// zokoanime's master for the same episode: English is the default.
const ENGLISH_DEFAULT: &str =
    include_str!("../../../tests/fixtures/hls/dual_audio_english_default.m3u8");
/// A master whose variants carry their own audio.
const SINGLE_AUDIO: &str = include_str!("../../../tests/fixtures/hls/single_audio.m3u8");

fn alternatives(master: &str) -> Vec<AlternativeMedia> {
    m3u8_rs::parse_master_playlist_res(master.as_bytes())
        .expect("a master")
        .alternatives
}

fn audio(group: &str, name: &str, language: Option<&str>, default: bool) -> AlternativeMedia {
    AlternativeMedia {
        media_type: AlternativeMediaType::Audio,
        uri: Some(format!("{name}.m3u8")),
        group_id: group.to_string(),
        language: language.map(str::to_string),
        name: name.to_string(),
        default,
        autoselect: default,
        ..AlternativeMedia::default()
    }
}

/// The names of the renditions marked default after the rule ran for
/// `wanted`.
fn defaults_after(mut alts: Vec<AlternativeMedia>, wanted: Wanted) -> Vec<String> {
    start_on(&mut alts, wanted);
    alts.iter()
        .filter(|a| a.default)
        .map(|a| a.name.clone())
        .collect()
}

#[test]
fn the_mode_names_the_audio_it_wants() {
    assert_eq!(Wanted::for_mode("sub"), Some(Wanted::Original));
    assert_eq!(Wanted::for_mode("dub"), Some(Wanted::Dubbed));
    assert_eq!(Wanted::for_mode(""), None);
    assert_eq!(Wanted::for_mode("raw"), None);
}

#[test]
fn a_dub_play_of_a_japanese_default_master_starts_on_english() {
    assert_eq!(
        defaults_after(alternatives(JAPANESE_DEFAULT), Wanted::Dubbed),
        ["English"]
    );
}

#[test]
fn the_rendition_made_default_is_also_autoselect() {
    let mut alts = alternatives(JAPANESE_DEFAULT);
    start_on(&mut alts, Wanted::Dubbed);
    let english = alts.iter().find(|a| a.name == "English").expect("English");
    assert!(english.default && english.autoselect);
}

#[test]
fn a_sub_play_of_a_japanese_default_master_keeps_japanese() {
    assert_eq!(
        defaults_after(alternatives(JAPANESE_DEFAULT), Wanted::Original),
        ["Japanese"]
    );
}

#[test]
fn a_dub_play_of_an_english_default_master_keeps_english() {
    assert_eq!(
        defaults_after(alternatives(ENGLISH_DEFAULT), Wanted::Dubbed),
        ["English"]
    );
}

#[test]
fn a_sub_play_of_an_english_default_master_starts_on_japanese() {
    assert_eq!(
        defaults_after(alternatives(ENGLISH_DEFAULT), Wanted::Original),
        ["Japanese"]
    );
}

#[test]
fn only_the_flags_change() {
    let before = alternatives(JAPANESE_DEFAULT);
    let mut after = before.clone();
    start_on(&mut after, Wanted::Dubbed);
    for (b, a) in before.iter().zip(&after) {
        assert_eq!(
            (&b.uri, &b.group_id, &b.language, &b.name, &b.channels),
            (&a.uri, &a.group_id, &a.language, &a.name, &a.channels)
        );
    }
}

#[test]
fn a_master_without_audio_renditions_has_nothing_to_choose() {
    let mut alts = alternatives(SINGLE_AUDIO);
    assert!(alts.is_empty());
    start_on(&mut alts, Wanted::Dubbed);
    assert!(alts.is_empty());
    assert_eq!(hint(SINGLE_AUDIO.as_bytes(), Wanted::Dubbed), None);
}

#[test]
fn a_group_with_one_rendition_keeps_its_flags() {
    let alts = vec![audio("a", "Japanese", Some("ja"), true)];
    assert_eq!(defaults_after(alts, Wanted::Dubbed), ["Japanese"]);
}

#[test]
fn a_dub_play_with_no_other_language_keeps_the_default() {
    let alts = vec![
        audio("a", "Japanese", Some("ja"), true),
        audio("a", "Track 2", None, false),
    ];
    assert_eq!(defaults_after(alts, Wanted::Dubbed), ["Japanese"]);
}

#[test]
fn a_sub_play_with_no_japanese_keeps_the_default() {
    let alts = vec![
        audio("a", "English", Some("en"), true),
        audio("a", "Spanish", Some("es"), false),
    ];
    assert_eq!(defaults_after(alts, Wanted::Original), ["English"]);
}

#[test]
fn a_dub_play_without_english_starts_on_the_other_language() {
    let alts = vec![
        audio("a", "Japanese", Some("ja"), true),
        audio("a", "Track 2", None, false),
        audio("a", "Español", Some("es-419"), false),
    ];
    assert_eq!(defaults_after(alts, Wanted::Dubbed), ["Español"]);
}

#[test]
fn english_comes_first_among_the_dubs() {
    let alts = vec![
        audio("a", "Japanese", Some("ja"), true),
        audio("a", "Spanish", Some("es"), false),
        audio("a", "English", Some("en"), false),
    ];
    assert_eq!(defaults_after(alts, Wanted::Dubbed), ["English"]);
}

#[test]
fn a_rendition_without_a_language_is_read_by_its_name() {
    let alts = vec![
        audio("a", "Japanese", None, true),
        audio("a", "English", None, false),
    ];
    assert_eq!(defaults_after(alts.clone(), Wanted::Dubbed), ["English"]);
    assert_eq!(defaults_after(alts, Wanted::Original), ["Japanese"]);
}

#[test]
fn the_language_wins_over_the_name() {
    let alts = vec![
        audio("a", "English", Some("ja"), false),
        audio("a", "Japanese", Some("en"), true),
    ];
    // The renditions' names are wrong; their languages are not.
    assert_eq!(defaults_after(alts, Wanted::Original), ["English"]);
}

#[test]
fn three_letter_and_regional_tags_read_as_their_language() {
    let alts = vec![
        audio("a", "A", Some("JPN"), true),
        audio("a", "B", Some("en-US"), false),
    ];
    assert_eq!(defaults_after(alts.clone(), Wanted::Dubbed), ["B"]);
    let alts = vec![
        audio("a", "A", Some("eng"), true),
        audio("a", "B", Some("ja-JP"), false),
    ];
    assert_eq!(defaults_after(alts, Wanted::Original), ["B"]);
}

#[test]
fn each_group_is_decided_on_its_own() {
    let alts = vec![
        audio("aac", "Japanese", Some("ja"), true),
        audio("aac", "English", Some("en"), false),
        audio("ec3", "Japanese 5.1", Some("ja"), true),
        audio("ec3", "English 5.1", Some("en"), false),
        audio("mono", "Japanese mono", Some("ja"), true),
    ];
    assert_eq!(
        defaults_after(alts, Wanted::Dubbed),
        ["English", "English 5.1", "Japanese mono"]
    );
}

#[test]
fn subtitles_are_not_audio() {
    let mut subs = audio("s", "Japanese", Some("ja"), false);
    subs.media_type = AlternativeMediaType::Subtitles;
    let mut english = audio("s", "English", Some("en"), true);
    english.media_type = AlternativeMediaType::Subtitles;
    assert_eq!(
        defaults_after(vec![subs, english], Wanted::Original),
        ["English"]
    );
}

#[test]
fn the_hint_names_the_starting_language_and_the_others() {
    assert_eq!(
        hint(JAPANESE_DEFAULT.as_bytes(), Wanted::Dubbed),
        Some(AudioHint {
            language: "en".into(),
            others: vec!["ja".into()],
            covers_all: true,
        })
    );
    assert_eq!(
        hint(ENGLISH_DEFAULT.as_bytes(), Wanted::Original),
        Some(AudioHint {
            language: "ja".into(),
            others: vec!["en".into()],
            covers_all: true,
        })
    );
}

#[test]
fn the_hint_confirms_a_default_that_is_already_right() {
    // A tool told nothing would start right here too; telling it the
    // language costs nothing and holds whatever it prefers to the play.
    assert_eq!(
        hint(ENGLISH_DEFAULT.as_bytes(), Wanted::Dubbed).map(|h| h.language),
        Some("en".into())
    );
}

#[test]
fn no_hint_for_a_rendition_a_language_cannot_single_out() {
    let master = "#EXTM3U\n\
        #EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID=\"a\",NAME=\"Japanese\",DEFAULT=YES,URI=\"ja.m3u8\"\n\
        #EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID=\"a\",NAME=\"English\",URI=\"en.m3u8\"\n\
        #EXT-X-STREAM-INF:BANDWIDTH=1,AUDIO=\"a\"\nv.m3u8\n";
    assert_eq!(hint(master.as_bytes(), Wanted::Dubbed), None);
    let master = "#EXTM3U\n\
        #EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID=\"a\",NAME=\"Japanese\",LANGUAGE=\"ja\",DEFAULT=YES,URI=\"ja.m3u8\"\n\
        #EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID=\"a\",NAME=\"English\",LANGUAGE=\"en\",URI=\"en.m3u8\"\n\
        #EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID=\"a\",NAME=\"English commentary\",LANGUAGE=\"en\",URI=\"enc.m3u8\"\n\
        #EXT-X-STREAM-INF:BANDWIDTH=1,AUDIO=\"a\"\nv.m3u8\n";
    assert_eq!(hint(master.as_bytes(), Wanted::Dubbed), None);
}

#[test]
fn no_hint_for_a_language_that_is_not_a_plain_tag() {
    let master = "#EXTM3U\n\
        #EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID=\"a\",NAME=\"Japanese\",LANGUAGE=\"ja\",DEFAULT=YES,URI=\"ja.m3u8\"\n\
        #EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID=\"a\",NAME=\"English\",LANGUAGE=\"en]/b,--exec=x\",URI=\"en.m3u8\"\n\
        #EXT-X-STREAM-INF:BANDWIDTH=1,AUDIO=\"a\"\nv.m3u8\n";
    assert_eq!(hint(master.as_bytes(), Wanted::Dubbed), None);
}

#[test]
fn an_unshaped_other_language_is_left_out_of_the_hint() {
    let master = "#EXTM3U\n\
        #EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID=\"a\",NAME=\"Japanese\",LANGUAGE=\"ja\",DEFAULT=YES,URI=\"ja.m3u8\"\n\
        #EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID=\"a\",NAME=\"English\",LANGUAGE=\"en\",URI=\"en.m3u8\"\n\
        #EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID=\"a\",NAME=\"Other\",LANGUAGE=\"x:y\",URI=\"o.m3u8\"\n\
        #EXT-X-STREAM-INF:BANDWIDTH=1,AUDIO=\"a\"\nv.m3u8\n";
    assert_eq!(
        hint(master.as_bytes(), Wanted::Dubbed),
        Some(AudioHint {
            language: "en".into(),
            others: vec!["ja".into()],
            // The rendition left out is still there for a tool to keep.
            covers_all: false,
        })
    );
}

#[test]
fn the_hint_does_not_cover_a_rendition_a_drop_cannot_reach() {
    // Each master holds a rendition ffmpeg can keep once the others'
    // languages are dropped: one with no language, one whose language
    // is not a plain tag, one riding in the variants.
    for other in [
        "NAME=\"Other\",URI=\"o.m3u8\"",
        "NAME=\"Other\",LANGUAGE=\"x:y\",URI=\"o.m3u8\"",
        "NAME=\"Spanish\",LANGUAGE=\"es\"",
    ] {
        let master = format!(
            "#EXTM3U\n\
             #EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID=\"a\",NAME=\"Japanese\",LANGUAGE=\"ja\",DEFAULT=YES,URI=\"ja.m3u8\"\n\
             #EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID=\"a\",NAME=\"English\",LANGUAGE=\"en\",URI=\"en.m3u8\"\n\
             #EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID=\"b\",{other}\n\
             #EXT-X-STREAM-INF:BANDWIDTH=1,AUDIO=\"a\"\nv.m3u8\n"
        );
        let hint = hint(master.as_bytes(), Wanted::Dubbed).expect("a hint");
        assert_eq!(hint.language, "en", "{other}");
        assert!(!hint.covers_all, "{other}");
    }
}

#[test]
fn the_hint_covers_a_same_language_rendition_in_another_group() {
    // ffmpeg may keep either English rendition; both are English.
    let master = "#EXTM3U\n\
        #EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID=\"a\",NAME=\"Japanese\",LANGUAGE=\"ja\",DEFAULT=YES,URI=\"ja.m3u8\"\n\
        #EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID=\"a\",NAME=\"English\",LANGUAGE=\"en\",URI=\"en.m3u8\"\n\
        #EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID=\"b\",NAME=\"English 5.1\",LANGUAGE=\"EN\",URI=\"en6.m3u8\"\n\
        #EXT-X-STREAM-INF:BANDWIDTH=1,AUDIO=\"a\"\nv.m3u8\n";
    let hint = hint(master.as_bytes(), Wanted::Dubbed).expect("a hint");
    assert!(hint.covers_all);
}

#[test]
fn no_hint_from_a_body_that_is_not_a_master() {
    assert_eq!(hint(b"<html>nope</html>", Wanted::Dubbed), None);
    assert!(!has_separate_audio(b"<html>nope</html>"));
}

#[test]
fn separate_audio_is_audio_with_a_playlist_of_its_own() {
    assert!(has_separate_audio(JAPANESE_DEFAULT.as_bytes()));
    assert!(has_separate_audio(ENGLISH_DEFAULT.as_bytes()));
    assert!(!has_separate_audio(SINGLE_AUDIO.as_bytes()));
    // An audio rendition without a URI rides in the variants.
    let muxed = "#EXTM3U\n\
        #EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID=\"a\",NAME=\"Japanese\",LANGUAGE=\"ja\",DEFAULT=YES\n\
        #EXT-X-STREAM-INF:BANDWIDTH=1,AUDIO=\"a\"\nv.m3u8\n";
    assert!(!has_separate_audio(muxed.as_bytes()));
}

#[test]
fn the_spoken_language_reads_language_then_name() {
    assert_eq!(
        spoken(&audio("a", "x", Some("jpn"), false)).as_deref(),
        Some("ja")
    );
    assert_eq!(
        spoken(&audio("a", "English", None, false)).as_deref(),
        Some("en")
    );
    assert_eq!(
        spoken(&audio("a", "English", Some("und"), false)).as_deref(),
        Some("en")
    );
    assert_eq!(spoken(&audio("a", "Track 1", None, false)), None);
}

#[test]
fn the_hint_lists_other_languages_from_every_group() {
    // ffmpeg discards by language across every audio stream, so a
    // second group's Japanese, spelled differently, is listed too.
    let master = "#EXTM3U\n\
        #EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID=\"aac\",NAME=\"Japanese\",LANGUAGE=\"ja\",DEFAULT=YES,URI=\"ja.m3u8\"\n\
        #EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID=\"aac\",NAME=\"English\",LANGUAGE=\"en\",URI=\"en.m3u8\"\n\
        #EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID=\"ec3\",NAME=\"Japanese 5.1\",LANGUAGE=\"jpn\",DEFAULT=YES,URI=\"ja6.m3u8\"\n\
        #EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID=\"ec3\",NAME=\"English 5.1\",LANGUAGE=\"EN\",URI=\"en6.m3u8\"\n\
        #EXT-X-STREAM-INF:BANDWIDTH=1,AUDIO=\"aac\"\nv.m3u8\n";
    assert_eq!(
        hint(master.as_bytes(), Wanted::Dubbed),
        Some(AudioHint {
            language: "en".into(),
            others: vec!["ja".into(), "jpn".into()],
            covers_all: true,
        })
    );
}
