//! The download tools' own words for the audio a download starts on
//! ([`crate::scraper::audio_track::hint`]).
//!
//! yt-dlp reads the master and keeps one audio rendition, and ffmpeg
//! maps one, each by its own preference — both settle on the
//! rendition the master marks the default. So yt-dlp is given a format
//! that takes the hinted language's rendition first, and ffmpeg is told
//! to discard the other languages' renditions before it chooses. At a
//! set quality ffmpeg is also told to leave out the other variants'
//! video, since it would otherwise take the highest.

use crate::scraper::audio_track::AudioHint;

/// What the tools are told of a download's master, from one read of it
/// before the tool starts ([`super::download_transfer`]).
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub(crate) struct ToolSelection {
    /// The audio the download starts on; `None` keeps the master's
    /// default.
    pub(crate) audio: Option<AudioHint>,
    /// The `BANDWIDTH`s of the variants a set quality leaves out of the
    /// ffmpeg fallback's selection ([`other_variant_bitrates`]).
    pub(crate) video_discards: Vec<u64>,
    /// Whether the master names audio renditions with playlists of
    /// their own ([`crate::scraper::audio_track::has_separate_audio`]):
    /// yt-dlp then fetches the video and the audio as two parts, which
    /// ffmpeg joins ([`super::download::split`]).
    pub(crate) separate_audio: bool,
}

/// yt-dlp's arguments: a format whose first choice is the best video
/// with the hinted language's audio, then yt-dlp's own default
/// (`bv*+ba/b`) when no rendition carries that language. Nothing when
/// there is no hint.
#[must_use]
pub(crate) fn ytdlp_format(audio: Option<&AudioHint>) -> Vec<String> {
    audio.map_or_else(Vec::new, |hint| {
        vec![
            "-f".to_string(),
            format!("bv*+ba[language={}]/bv*+ba/b", hint.language),
        ]
    })
}

/// ffmpeg's input options, placed before `-i`: every other language's
/// audio discarded, so its automatic selection takes the hinted one.
/// Nothing when there is no hint.
#[must_use]
pub(crate) fn ffmpeg_discards(audio: Option<&AudioHint>) -> Vec<String> {
    audio.map_or_else(Vec::new, |hint| {
        hint.others
            .iter()
            .flat_map(|other| [format!("-discard:a:m:language:{other}"), "all".to_string()])
            .collect()
    })
}

/// ffmpeg's output options, placed after `-c copy` and before the
/// output: the kept audio tagged with the hinted language's ISO 639-2
/// code ([`crate::scraper::subtitle_language::iso639_2`]). The mp4
/// muxer drops the two-letter `LANGUAGE` ffmpeg reads from the master,
/// and keeps a three-letter one. Nothing without a hint, for a language
/// with no code, and when the master holds a rendition the discards
/// cannot reach, which ffmpeg may keep instead: never a guess.
#[must_use]
pub(crate) fn ffmpeg_language_tag(audio: Option<&AudioHint>) -> Vec<String> {
    audio
        .filter(|hint| hint.covers_all)
        .and_then(|hint| crate::scraper::subtitle_language::iso639_2(&hint.language))
        .map_or_else(Vec::new, |code| {
            vec!["-metadata:s:a:0".to_string(), format!("language={code}")]
        })
}

/// The `BANDWIDTH`s of the variants a download at `quality` does not
/// take, from a master whose audio sits in renditions of their own —
/// the one master [`crate::scraper::hls::stream_url`] keeps whole at a
/// set quality. Empty at `best`, for a height the master does not
/// serve, and for any other master, whose URL already names the
/// variant.
#[must_use]
pub(crate) fn other_variant_bitrates(master: &[u8], quality: Option<&str>) -> Vec<u64> {
    if !crate::scraper::audio_track::has_separate_audio(master) {
        return Vec::new();
    }
    let Ok(parsed) = m3u8_rs::parse_master_playlist_res(master) else {
        return Vec::new();
    };
    let variants: Vec<&m3u8_rs::VariantStream> =
        parsed.variants.iter().filter(|v| !v.is_i_frame).collect();
    let Some(chosen) = chosen_bitrate(&variants, quality) else {
        return Vec::new();
    };
    let mut others: Vec<u64> = Vec::new();
    for v in &variants {
        if v.bandwidth != chosen && !others.contains(&v.bandwidth) {
            others.push(v.bandwidth);
        }
    }
    others
}

/// The bandwidth of the variant `quality` names, as
/// [`crate::scraper::hls::select_variant`] picks it from the variants
/// with a resolution, highest first and in playlist order within a
/// height: `worst` the last, a height the first of it.
fn chosen_bitrate(variants: &[&m3u8_rs::VariantStream], quality: Option<&str>) -> Option<u64> {
    let mut sized: Vec<(u64, u64)> = variants
        .iter()
        .filter_map(|v| v.resolution.map(|r| (r.height, v.bandwidth)))
        .collect();
    sized.sort_by(|a, b| b.0.cmp(&a.0));
    match quality? {
        "best" => None,
        "worst" => sized.last().map(|(_, b)| *b),
        q => sized
            .iter()
            .find(|(h, _)| h.to_string() == q)
            .map(|(_, b)| *b),
    }
}

/// ffmpeg's input options, placed before `-i`, that leave the video of
/// the variants at `bitrates` out of its automatic selection, which
/// would otherwise take the highest.
#[must_use]
pub(crate) fn ffmpeg_video_discards(bitrates: &[u64]) -> Vec<String> {
    bitrates
        .iter()
        .flat_map(|b| {
            [
                format!("-discard:v:m:variant_bitrate:{b}"),
                "all".to_string(),
            ]
        })
        .collect()
}

#[cfg(test)]
#[path = "download_audio_test.rs"]
mod tests;
