//! What a dub file's master declares, against masters the stream hosts
//! served for dub pages in the fake-dub study, and against the shapes
//! they stand for.

use super::*;

const THREE_TRACKS: &str = include_str!("../../../tests/fixtures/hls/dub/three_tracks.m3u8");
const SEVENTEEN_TRACKS: &str =
    include_str!("../../../tests/fixtures/hls/dub/seventeen_tracks.m3u8");
const FIFTEEN_TRACKS: &str = include_str!("../../../tests/fixtures/hls/dub/fifteen_tracks.m3u8");
const JAPANESE_DEFAULT: &str =
    include_str!("../../../tests/fixtures/hls/dual_audio_japanese_default.m3u8");
const ONE_TRACK_DUB: &str = include_str!("../../../tests/fixtures/hls/dub/one_track_dub.m3u8");
const COPIED_SUB_DUB: &str = include_str!("../../../tests/fixtures/hls/dub/copied_sub_dub.m3u8");
const SINGLE_AUDIO: &str = include_str!("../../../tests/fixtures/hls/single_audio.m3u8");

/// A master with one variant and an audio rendition per `(language,
/// name)` in group `aud`.
fn master(renditions: &[(Option<&str>, &str)]) -> String {
    let mut text = String::from("#EXTM3U\n");
    for (language, name) in renditions {
        let language = language.map_or(String::new(), |l| format!(",LANGUAGE=\"{l}\""));
        text.push_str(&format!(
            "#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID=\"aud\",NAME=\"{name}\"{language},URI=\"{name}.m3u8\"\n"
        ));
    }
    text.push_str("#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=640x360,AUDIO=\"aud\"\nv.m3u8\n");
    text
}

#[test]
fn a_dub_file_holding_an_english_track_among_others_declares_a_dub() {
    for (what, text) in [
        ("three tracks", THREE_TRACKS),
        ("seventeen tracks", SEVENTEEN_TRACKS),
        ("fifteen tracks, two of one language", FIFTEEN_TRACKS),
        ("Japanese marked the default", JAPANESE_DEFAULT),
    ] {
        assert_eq!(dub_declared(text.as_bytes()), Declared::Yes, "{what}");
    }
}

#[test]
fn a_file_whose_audio_rides_in_its_variants_says_nothing() {
    for (what, text) in [
        ("one variant and an I-frame stanza", ONE_TRACK_DUB),
        ("the copied sub the study found", COPIED_SUB_DUB),
        ("a sub's three variants", SINGLE_AUDIO),
    ] {
        assert_eq!(dub_declared(text.as_bytes()), Declared::Silent, "{what}");
    }
}

#[test]
fn renditions_all_in_japanese_declare_no_dub() {
    let two = master(&[(Some("ja"), "Japanese"), (Some("jpn"), "Japanese 2")]);
    assert_eq!(dub_declared(two.as_bytes()), Declared::No);
    let one = master(&[(Some("ja-JP"), "Main")]);
    assert_eq!(dub_declared(one.as_bytes()), Declared::No);
    let named = master(&[(None, "Japanese")]);
    assert_eq!(
        dub_declared(named.as_bytes()),
        Declared::No,
        "a rendition with no LANGUAGE is read by its NAME"
    );
}

#[test]
fn one_rendition_in_another_language_declares_a_dub() {
    let one = master(&[(Some("en"), "English")]);
    assert_eq!(dub_declared(one.as_bytes()), Declared::Yes);
    let spanish = master(&[(Some("ja"), "Japanese"), (Some("es-419"), "Latino")]);
    assert_eq!(dub_declared(spanish.as_bytes()), Declared::Yes);
}

#[test]
fn renditions_whose_languages_are_not_said_leave_the_file_unclear() {
    // The rule starts a dub play only on a track in a known language
    // other than Japanese; with none, the playlist's choice plays,
    // Japanese here, so the file is no dub's word.
    let unsaid = master(&[(Some("ja"), "Japanese"), (Some("und"), "Track 2")]);
    assert_eq!(dub_declared(unsaid.as_bytes()), Declared::Unclear);
    let untagged = master(&[(None, "Track 1")]);
    assert_eq!(dub_declared(untagged.as_bytes()), Declared::Unclear);
    let beside_english = master(&[(Some("und"), "Track 1"), (Some("en"), "English")]);
    assert_eq!(dub_declared(beside_english.as_bytes()), Declared::Yes);
}

#[test]
fn renditions_that_are_not_audio_declare_nothing() {
    let text = "#EXTM3U\n\
        #EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID=\"subs\",NAME=\"English\",LANGUAGE=\"en\",URI=\"en.m3u8\"\n\
        #EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=640x360,SUBTITLES=\"subs\"\nv.m3u8\n";
    assert_eq!(dub_declared(text.as_bytes()), Declared::Silent);
}

#[test]
fn what_is_not_a_master_declares_nothing() {
    let media = "#EXTM3U\n#EXT-X-TARGETDURATION:6\n#EXTINF:6.0,\nseg0.ts\n#EXT-X-ENDLIST\n";
    for (what, text) in [
        ("a media playlist", media),
        ("a page", "<!DOCTYPE html><html></html>"),
        ("nothing", ""),
    ] {
        assert_eq!(dub_declared(text.as_bytes()), Declared::Silent, "{what}");
    }
}

#[test]
fn only_the_audio_groups_a_variant_plays_are_read() {
    // A group no variant names is never played: an English track there
    // gives a dub play nothing to start on.
    let unused_english = "#EXTM3U\n\
        #EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID=\"a\",NAME=\"Japanese\",LANGUAGE=\"ja\",URI=\"ja.m3u8\"\n\
        #EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID=\"b\",NAME=\"English\",LANGUAGE=\"en\",URI=\"en.m3u8\"\n\
        #EXT-X-STREAM-INF:BANDWIDTH=1,RESOLUTION=640x360,AUDIO=\"a\"\nv.m3u8\n";
    assert_eq!(dub_declared(unused_english.as_bytes()), Declared::No);
    let unused_japanese = unused_english.replace("AUDIO=\"a\"", "AUDIO=\"b\"");
    assert_eq!(dub_declared(unused_japanese.as_bytes()), Declared::Yes);
    // Variants that name no group leave every rendition to be read.
    let unnamed = unused_english.replace(",AUDIO=\"a\"", "");
    assert_eq!(dub_declared(unnamed.as_bytes()), Declared::Yes);
}
