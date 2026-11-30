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
/// (1080p), 2800000 (720p) and 800000 (360p by its RESOLUTION, though
/// it is named "480p"), audio separate.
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

fn separate_master(variants: &[(u64, Option<u64>)]) -> String {
    let mut m = String::from(
        "#EXTM3U\n#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID=\"a\",NAME=\"en\",LANGUAGE=\"en\",DEFAULT=YES,URI=\"en.m3u8\"\n",
    );
    for (i, (bandwidth, height)) in variants.iter().enumerate() {
        let resolution =
            height.map_or(String::new(), |h| format!(",RESOLUTION={}x{h}", h * 16 / 9));
        m.push_str(&format!(
            "#EXT-X-STREAM-INF:BANDWIDTH={bandwidth}{resolution},AUDIO=\"a\"\nv{i}.m3u8\n"
        ));
    }
    m
}

#[test]
fn worst_keeps_the_variant_the_resolve_would_pick() {
    // `select_variant` takes the last of the lowest height, in
    // playlist order.
    let master = separate_master(&[(900, Some(1080)), (300, Some(360)), (200, Some(360))]);
    assert_eq!(
        other_variant_bitrates(master.as_bytes(), Some("worst")),
        [900, 300]
    );
}

#[test]
fn a_variant_without_a_resolution_is_left_out_too() {
    let master = separate_master(&[(9000, None), (900, Some(1080)), (300, Some(720))]);
    assert_eq!(
        other_variant_bitrates(master.as_bytes(), Some("720")),
        [9000, 900]
    );
}

fn variants() -> impl Strategy<Value = Vec<(u64, Option<u64>)>> {
    proptest::collection::vec(
        (
            proptest::sample::select(vec![100u64, 200, 300, 900, 5000]),
            proptest::option::of(proptest::sample::select(vec![360u64, 480, 720, 1080])),
        ),
        0..6,
    )
}

proptest! {
    /// What a set quality leaves out is the other variants'
    /// bandwidths, each once, never the chosen one's; and nothing at
    /// best, with no quality, or for a height the master lacks.
    #[test]
    fn the_left_out_bitrates_are_the_other_variants(
        vs in variants(),
        quality in proptest::sample::select(vec!["best", "worst", "360", "480", "720", "1080", "240"]),
    ) {
        let master = separate_master(&vs);
        let out = other_variant_bitrates(master.as_bytes(), Some(quality));
        let mut seen = std::collections::HashSet::new();
        for b in &out {
            prop_assert!(seen.insert(*b), "duplicate {b}");
            prop_assert!(vs.iter().any(|(bw, _)| bw == b));
        }
        let parsed: Vec<crate::scraper::hls::MasterVariant> =
            crate::scraper::hls::parse_master_variants(&master);
        // At best the master is kept whole and ffmpeg takes the
        // highest itself, so nothing is left out.
        let chosen = if quality == "best" {
            None
        } else {
            crate::scraper::hls::select_variant(&parsed, quality)
        };
        match chosen {
            None => prop_assert!(out.is_empty()),
            Some(chosen) => {
                let i: usize = chosen.url.trim_start_matches('v').trim_end_matches(".m3u8").parse().expect("index");
                let kept = vs[i].0;
                prop_assert!(!out.contains(&kept));
                for (bw, _) in &vs {
                    prop_assert!(*bw == kept || out.contains(bw));
                }
            }
        }
        prop_assert!(other_variant_bitrates(master.as_bytes(), None).is_empty());
        let muxed = master.lines().filter(|l| !l.starts_with("#EXT-X-MEDIA")).collect::<Vec<_>>().join("\n");
        prop_assert!(other_variant_bitrates(muxed.as_bytes(), Some(quality)).is_empty());
    }

    /// One discard per bitrate, in order, each followed by `all`.
    #[test]
    fn each_bitrate_is_one_discard(bitrates in proptest::collection::vec(1u64..10_000_000, 0..5)) {
        let args = ffmpeg_video_discards(&bitrates);
        prop_assert_eq!(args.len(), 2 * bitrates.len());
        for (pair, b) in args.chunks(2).zip(&bitrates) {
            prop_assert_eq!(&pair[0], &format!("-discard:v:m:variant_bitrate:{b}"));
            prop_assert_eq!(pair[1].as_str(), "all");
        }
    }
}
