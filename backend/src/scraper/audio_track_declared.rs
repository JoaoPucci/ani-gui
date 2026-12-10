//! What a dub file's master says of its own audio, read before
//! anything else is asked of it; split from [`super`] so each file
//! stays inside the CRAP gate's per-file bar.
//!
//! A file served for a dub may carry its audio as separate renditions
//! (`EXT-X-MEDIA:TYPE=AUDIO`), each with a language, or inside its
//! variants with nothing said of the language at all. The first kind
//! declares itself: a rendition in a language other than Japanese is
//! one the audio-track rule can start a dub play on
//! ([`super::starting`]), and renditions all in Japanese are a file
//! with no dub in it. Renditions that say no language beside none in
//! another leave it unclear. The second kind says nothing, and only a
//! comparison with something else can tell what it holds.

use m3u8_rs::AlternativeMediaType;

/// What a master says of whether its file holds a dub.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Declared {
    /// The file carries separate audio renditions, one of them in a
    /// language known to be other than Japanese: a dub play has a track
    /// to start on.
    Yes,
    /// The file carries separate audio renditions, none in a language
    /// known to be other than Japanese and not all known to be
    /// Japanese: a dub play has no track the rule can start on, and
    /// what plays is the playlist's choice, in a language nobody says.
    Unclear,
    /// Every separate audio rendition is in Japanese: the file has no
    /// dub.
    No,
    /// The file carries no separate audio renditions: its audio rides
    /// in its variants, and the master says nothing of its language.
    Silent,
}

/// What `master` declares of a dub ([`Declared`]), from the audio
/// renditions in the groups its variants play, or from every one when
/// they name none that has any. Bytes that are not a master playlist
/// declare nothing: [`Declared::Silent`].
#[must_use]
pub fn dub_declared(master: &[u8]) -> Declared {
    let Ok(parsed) = m3u8_rs::parse_master_playlist_res(master) else {
        return Declared::Silent;
    };
    let audio: Vec<_> = parsed
        .alternatives
        .iter()
        .filter(|a| a.media_type == AlternativeMediaType::Audio)
        .collect();
    if audio.is_empty() {
        return Declared::Silent;
    }
    let played: Vec<_> = audio
        .iter()
        .filter(|a| {
            parsed
                .variants
                .iter()
                .any(|v| v.audio.as_deref() == Some(a.group_id.as_str()))
        })
        .collect();
    let read = if played.is_empty() {
        audio.iter().collect()
    } else {
        played
    };
    let spoken: Vec<Option<String>> = read.into_iter().map(|a| super::spoken(a)).collect();
    if spoken.iter().all(|l| l.as_deref() == Some("ja")) {
        Declared::No
    } else if spoken.iter().flatten().any(|l| l != "ja") {
        Declared::Yes
    } else {
        Declared::Unclear
    }
}

#[cfg(test)]
#[path = "audio_track_declared_test.rs"]
mod tests;

#[cfg(test)]
#[path = "audio_track_declared_prop_test.rs"]
mod prop_tests;
