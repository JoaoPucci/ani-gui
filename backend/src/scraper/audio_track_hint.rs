//! The audio-track rule's answer for a tool that reads the master
//! itself; split from [`super`] so each file stays inside the CRAP
//! gate's per-file bar.

use super::Wanted;
use m3u8_rs::AlternativeMediaType;

/// What a tool reading the master itself is told: the language of the
/// rendition the play starts on, and the languages of the others in
/// its group.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AudioHint {
    /// The starting rendition's `LANGUAGE`, as the playlist writes it.
    pub language: String,
    /// The other renditions' `LANGUAGE`s in its group, as written,
    /// each once.
    pub others: Vec<String>,
}

/// The hint for a tool that plays or downloads `master` for a play
/// wanting `wanted`: the first audio group, in playlist order, whose
/// starting rendition the rule moves to or confirms. `None` when no
/// group has one, when that rendition carries no `LANGUAGE`, or when
/// another rendition in its group carries the same one — a tool that
/// selects by language could not tell them apart — and when a
/// language is not shaped like a plain tag, since the text goes into a
/// tool's command line.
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
    let mut others: Vec<String> = Vec::new();
    for (j, &i) in members.iter().enumerate() {
        let Some(other) = alternatives[i].language.as_deref() else {
            continue;
        };
        if j != k && other.eq_ignore_ascii_case(&language) {
            return None;
        }
        if j != k && is_plain_tag(other) && !others.iter().any(|o| o == other) {
            others.push(other.to_string());
        }
    }
    Some(AudioHint { language, others })
}

/// Whether `tag` is shaped like a plain language tag — letters, then
/// `-`-separated letters and digits — and so safe on a tool's command
/// line, inside a format filter or a stream specifier.
fn is_plain_tag(tag: &str) -> bool {
    let mut parts = tag.split('-');
    let first_ok = parts
        .next()
        .is_some_and(|p| (2..=8).contains(&p.len()) && p.bytes().all(|b| b.is_ascii_alphabetic()));
    first_ok
        && parts.all(|p| (1..=8).contains(&p.len()) && p.bytes().all(|b| b.is_ascii_alphanumeric()))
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
