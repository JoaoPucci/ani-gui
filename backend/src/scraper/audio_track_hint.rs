//! The audio-track rule's answer for a tool that reads the master
//! itself; split from [`super`] so each file stays inside the CRAP
//! gate's per-file bar.

use super::language::is_plain_tag;
use super::Wanted;
use m3u8_rs::AlternativeMediaType;

/// What a tool reading the master itself is told: the language of the
/// rendition the play starts on, and the other languages the master's
/// audio renditions are tagged with, in any group.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AudioHint {
    /// The starting rendition's `LANGUAGE`, as the playlist writes it.
    pub language: String,
    /// The other audio renditions' `LANGUAGE`s, in every group, as
    /// written, each once. A rendition with no `LANGUAGE`, or one not
    /// shaped like a plain tag, is not among them: a tool that drops
    /// renditions by language (the ffmpeg fallback) cannot name it.
    pub others: Vec<String>,
    /// Whether every audio rendition in the master, in every group,
    /// has a playlist of its own and a `LANGUAGE` shaped like a plain
    /// tag: each is then in `language` or among `others`, and a tool
    /// that drops `others` keeps a rendition in `language`. One with
    /// no `LANGUAGE`, one not shaped like a tag, or one riding in the
    /// variants is out of a drop's reach, and may be the one the tool
    /// keeps instead.
    pub covers_all: bool,
}

/// The hint for a tool that plays or downloads `master` for a play
/// wanting `wanted`: the first audio group, in playlist order, whose
/// starting rendition the rule moves to or confirms. `None` when no
/// group has one, when that rendition carries no `LANGUAGE`, or when
/// another rendition in its group carries the same one, in any casing
/// — a tool that selects by language could not tell them apart — and
/// when the language is not shaped like a plain tag, since the text
/// goes into a tool's command line. `master` is read as the player
/// reads it ([`crate::proxy::m3u8::as_the_player_reads`]).
#[must_use]
pub fn hint(master: &[u8], wanted: Wanted) -> Option<AudioHint> {
    let alternatives = m3u8_rs::parse_master_playlist_res(master)
        .ok()?
        .alternatives;
    let (members, k) = super::audio_groups(&alternatives)
        .into_iter()
        .find_map(|members| {
            super::starting_in(&alternatives, &members, wanted).map(|k| (members, k))
        })?;
    let language = alternatives[members[k]]
        .language
        .clone()
        .filter(|l| is_plain_tag(l))?;
    let shares = |i: usize| {
        i != members[k]
            && alternatives[i]
                .language
                .as_deref()
                .is_some_and(|l| l.eq_ignore_ascii_case(&language))
    };
    if members.iter().any(|&i| shares(i)) {
        return None;
    }
    let audio = || {
        alternatives
            .iter()
            .filter(|a| a.media_type == AlternativeMediaType::Audio)
    };
    let covers_all =
        audio().all(|a| a.uri.is_some() && a.language.as_deref().is_some_and(is_plain_tag));
    let mut others: Vec<String> = Vec::new();
    let tagged = audio()
        .filter_map(|a| a.language.as_deref())
        .filter(|l| !l.eq_ignore_ascii_case(&language) && is_plain_tag(l));
    for other in tagged {
        if !others.iter().any(|o| o == other) {
            others.push(other.to_string());
        }
    }
    Some(AudioHint {
        language,
        others,
        covers_all,
    })
}

/// Whether `master` names audio renditions with playlists of their own
/// — its variants then carry no audio a tool could keep on its own.
#[must_use]
pub fn has_separate_audio(master: &[u8]) -> bool {
    m3u8_rs::parse_master_playlist_res(master).is_ok_and(|m| {
        m.alternatives
            .iter()
            .any(|a| a.media_type == AlternativeMediaType::Audio && a.uri.is_some())
    })
}
