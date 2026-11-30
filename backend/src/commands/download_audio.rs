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

#[cfg(test)]
#[path = "download_audio_test.rs"]
mod tests;
