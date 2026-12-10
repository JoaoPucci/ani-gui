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
//! with no dub in it. The second kind says nothing, and only a
//! comparison with something else can tell what it holds.

use m3u8_rs::AlternativeMediaType;

/// What a master says of whether its file holds a dub.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Declared {
    /// The file carries separate audio renditions, and not every one
    /// of them is in Japanese: a dub play has a track to start on, or
    /// one whose language is not said, which is taken at its word as
    /// the playlist's choice is.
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

/// What `master` declares of a dub ([`Declared`]). Bytes that are not
/// a master playlist declare nothing: [`Declared::Silent`].
#[must_use]
pub fn dub_declared(master: &[u8]) -> Declared {
    let Ok(parsed) = m3u8_rs::parse_master_playlist_res(master) else {
        return Declared::Silent;
    };
    let mut audio = parsed
        .alternatives
        .iter()
        .filter(|a| a.media_type == AlternativeMediaType::Audio)
        .peekable();
    if audio.peek().is_none() {
        return Declared::Silent;
    }
    if audio.all(|a| super::spoken(a).as_deref() == Some("ja")) {
        Declared::No
    } else {
        Declared::Yes
    }
}

#[cfg(test)]
#[path = "audio_track_declared_test.rs"]
mod tests;

#[cfg(test)]
#[path = "audio_track_declared_prop_test.rs"]
mod prop_tests;
