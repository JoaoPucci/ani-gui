//! The download tools' arguments for a hint, and for none.

use super::*;
use proptest::prelude::*;

fn hint(language: &str, others: &[&str]) -> AudioHint {
    AudioHint {
        language: language.into(),
        others: others.iter().map(|o| (*o).to_string()).collect(),
    }
}

#[test]
fn ytdlp_takes_the_languages_rendition_first_then_its_own_default() {
    assert_eq!(
        ytdlp_format(Some(&hint("en", &["ja"]))),
        ["-f", "bv*+ba[language=en]/bv*+ba/b"]
    );
}

#[test]
fn ffmpeg_discards_every_other_language() {
    assert_eq!(
        ffmpeg_discards(Some(&hint("en", &["ja", "es"]))),
        [
            "-discard:a:m:language:ja",
            "all",
            "-discard:a:m:language:es",
            "all"
        ]
    );
    assert!(ffmpeg_discards(Some(&hint("en", &[]))).is_empty());
}

#[test]
fn no_hint_is_no_arguments() {
    assert!(ytdlp_format(None).is_empty());
    assert!(ffmpeg_discards(None).is_empty());
}

fn tag() -> impl Strategy<Value = String> {
    "[a-z]{2,3}(-[A-Z]{2})?"
}

proptest! {
    /// The format names the hinted language once, in its first
    /// alternative, and always falls back to yt-dlp's own default.
    #[test]
    fn the_format_falls_back_to_the_default(language in tag(), others in proptest::collection::vec(tag(), 0..4)) {
        let others: Vec<&str> = others.iter().map(String::as_str).collect();
        let args = ytdlp_format(Some(&hint(&language, &others)));
        prop_assert_eq!(args.len(), 2);
        prop_assert_eq!(args[0].as_str(), "-f");
        let alternatives: Vec<&str> = args[1].split('/').collect();
        prop_assert_eq!(alternatives[0], format!("bv*+ba[language={language}]"));
        prop_assert_eq!(&alternatives[1..], &["bv*+ba", "b"]);
    }

    /// ffmpeg discards one stream specifier per other language, never
    /// the hinted one, each followed by `all`.
    #[test]
    fn ffmpeg_never_discards_the_hinted_language(language in tag(), others in proptest::collection::vec(tag(), 0..4)) {
        let others: Vec<String> = others.into_iter().filter(|o| *o != language).collect();
        let refs: Vec<&str> = others.iter().map(String::as_str).collect();
        let args = ffmpeg_discards(Some(&hint(&language, &refs)));
        prop_assert_eq!(args.len(), 2 * others.len());
        for (pair, other) in args.chunks(2).zip(&others) {
            prop_assert_eq!(&pair[0], &format!("-discard:a:m:language:{other}"));
            prop_assert_eq!(pair[1].as_str(), "all");
            prop_assert_ne!(other, &language);
        }
    }
}

/// megaplay.buzz's master for a dub episode: variants at 5500000
/// (1080p), 2800000 (720p) and 800000 (360p), audio separate.
const SEPARATE: &str = include_str!("../../../tests/fixtures/hls/dual_audio_japanese_default.m3u8");
/// A master whose variants carry their own audio.
const MUXED: &str = include_str!("../../../tests/fixtures/hls/single_audio.m3u8");

#[test]
fn a_set_quality_leaves_out_the_other_variants() {
    assert_eq!(
        other_variant_bitrates(SEPARATE.as_bytes(), Some("720")),
        [5_500_000, 800_000]
    );
    assert_eq!(
        other_variant_bitrates(SEPARATE.as_bytes(), Some("worst")),
        [5_500_000, 2_800_000]
    );
}

#[test]
fn nothing_is_left_out_at_best_or_for_an_unserved_height() {
    assert!(other_variant_bitrates(SEPARATE.as_bytes(), Some("best")).is_empty());
    assert!(other_variant_bitrates(SEPARATE.as_bytes(), None).is_empty());
    assert!(other_variant_bitrates(SEPARATE.as_bytes(), Some("480")).is_empty());
}

#[test]
fn a_master_with_muxed_audio_is_already_narrowed() {
    assert!(other_variant_bitrates(MUXED.as_bytes(), Some("720")).is_empty());
}

#[test]
fn ffmpeg_discards_each_left_out_variants_video() {
    assert_eq!(
        ffmpeg_video_discards(&[5_500_000, 800_000]),
        [
            "-discard:v:m:variant_bitrate:5500000",
            "all",
            "-discard:v:m:variant_bitrate:800000",
            "all"
        ]
    );
    assert!(ffmpeg_video_discards(&[]).is_empty());
}

#[test]
fn a_variant_sharing_the_chosen_bitrate_is_kept() {
    let master = "#EXTM3U\n\
        #EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID=\"a\",NAME=\"en\",LANGUAGE=\"en\",DEFAULT=YES,URI=\"en.m3u8\"\n\
        #EXT-X-STREAM-INF:BANDWIDTH=100,RESOLUTION=1280x720,AUDIO=\"a\"\na.m3u8\n\
        #EXT-X-STREAM-INF:BANDWIDTH=100,RESOLUTION=1920x1080,AUDIO=\"a\"\nb.m3u8\n\
        #EXT-X-STREAM-INF:BANDWIDTH=50,RESOLUTION=640x360,AUDIO=\"a\"\nc.m3u8\n";
    // ffmpeg names a variant's streams by bandwidth alone; a discard
    // of 100 would take the chosen 720p with it.
    assert_eq!(other_variant_bitrates(master.as_bytes(), Some("720")), [50]);
}
