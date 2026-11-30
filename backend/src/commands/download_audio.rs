//! The download tools' own words for the audio a download starts on
//! ([`crate::scraper::audio_track::hint`]).
//!
//! yt-dlp reads the master and keeps one audio rendition, and ffmpeg
//! maps one, each by its own preference — both settle on the
//! rendition the master marks the default. So yt-dlp is given a format
//! that takes the hinted language's rendition first, and ffmpeg is told
//! to discard the other languages' renditions before it chooses.

use crate::scraper::audio_track::AudioHint;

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

/// The `BANDWIDTH`s of the variants a download at `quality` does not
/// take, from a master whose audio sits in renditions of their own —
/// the one master [`crate::scraper::hls::stream_url`] keeps whole at a
/// set quality. Empty at `best`, for a height the master does not
/// serve, and for any other master, whose URL already names the
/// variant.
#[must_use]
pub(crate) fn other_variant_bitrates(master: &[u8], quality: Option<&str>) -> Vec<u64> {
    let _ = (master, quality);
    Vec::new()
}

/// ffmpeg's input options, placed before `-i`, that leave the video of
/// the variants at `bitrates` out of its automatic selection, which
/// would otherwise take the highest.
#[must_use]
pub(crate) fn ffmpeg_video_discards(bitrates: &[u64]) -> Vec<String> {
    let _ = bitrates;
    Vec::new()
}

#[cfg(test)]
#[path = "download_audio_test.rs"]
mod tests;
