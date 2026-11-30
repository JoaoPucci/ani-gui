//! Which audio rendition a play starts on.
//!
//! A master playlist can carry its audio as separate renditions
//! (`EXT-X-MEDIA:TYPE=AUDIO`), one per language, and mark one of them
//! `DEFAULT=YES`. Every player and download tool the app hands a stream
//! to starts on that default when told nothing else — hls.js, mpv,
//! VLC, yt-dlp, ffmpeg. The default is the host's, not the request's:
//! a host can file one dual-audio encode under both an episode's sub
//! and its dub page and mark Japanese the default on both, so a dub
//! play would start in Japanese.
//!
//! The rule here is the request's: a sub play starts on the Japanese
//! rendition, a dub play on the English one, or failing that on the
//! first rendition in a known language other than Japanese. A
//! rendition's language is read from its `LANGUAGE`, or from its `NAME`
//! when it has none, as subtitle tracks are read
//! ([`crate::scraper::subtitle_language::listed_tag`]). Each audio group
//! is decided on its own. A group with one rendition, a group where
//! nothing matches, and a mode other than sub or dub keep the
//! playlist's own choice.
//!
//! Two expressions of the one rule: [`start_on`] rewrites a parsed
//! master's flags, which the proxy serves to the built-in player, and
//! [`hint`] names the chosen rendition's language for a tool that
//! reads the upstream master itself and takes the language as a flag.

use m3u8_rs::{AlternativeMedia, AlternativeMediaType};

/// The audio a play asks for, from its mode.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Wanted {
    /// A sub play: the original Japanese audio.
    Original,
    /// A dub play: the dubbed audio.
    Dubbed,
}

impl Wanted {
    /// The audio `mode` asks for: `sub` the original, `dub` the dub,
    /// anything else nothing.
    #[must_use]
    pub fn for_mode(mode: &str) -> Option<Self> {
        match mode {
            "sub" => Some(Self::Original),
            "dub" => Some(Self::Dubbed),
            _ => None,
        }
    }
}

/// The language a rendition is spoken in: the primary subtag its
/// `LANGUAGE` names, or its `NAME` when the `LANGUAGE` names none, with
/// a three-letter code read as the language it stands for (`jpn` is
/// `ja`). `None` when neither names a language.
#[must_use]
pub fn spoken(rendition: &AlternativeMedia) -> Option<String> {
    let from_language = rendition
        .language
        .as_deref()
        .map(|l| crate::scraper::subtitle_language::listed_tag(l, ""));
    [
        from_language,
        Some(crate::scraper::subtitle_language::listed_tag(
            "",
            &rendition.name,
        )),
    ]
    .into_iter()
    .flatten()
    .find_map(|tag| primary_language(&tag))
}

/// The language subtag `tag` opens with, a three-letter code read as
/// the two-letter one it stands for. `None` for the tags that name no
/// language.
fn primary_language(tag: &str) -> Option<String> {
    let primary = tag.split('-').next()?.to_ascii_lowercase();
    if matches!(primary.as_str(), "und" | "mul" | "zxx" | "mis" | "") {
        return None;
    }
    Some(
        crate::scraper::subtitle_language::language_of_code(&primary)
            .map_or(primary, str::to_string),
    )
}

/// Of `group` — the audio renditions of one group, in playlist order —
/// the index of the one a play wanting `wanted` starts on, or `None`
/// to keep the playlist's choice.
#[must_use]
pub fn starting(group: &[&AlternativeMedia], wanted: Wanted) -> Option<usize> {
    if group.len() < 2 {
        return None;
    }
    let languages: Vec<Option<String>> = group.iter().map(|r| spoken(r)).collect();
    let first =
        |fit: &dyn Fn(&str) -> bool| languages.iter().position(|l| l.as_deref().is_some_and(fit));
    match wanted {
        Wanted::Original => first(&|l| l == "ja"),
        Wanted::Dubbed => first(&|l| l == "en").or_else(|| first(&|l| l != "ja")),
    }
}

/// Make each audio group's starting rendition ([`starting`]) the one
/// the playlist marks `DEFAULT=YES`, with `AUTOSELECT=YES` as the
/// specification requires of a default, and every other rendition in
/// its group `DEFAULT=NO`. Groups the rule keeps, and every
/// alternative that is not audio, are left as they are.
pub fn start_on(alternatives: &mut [AlternativeMedia], wanted: Wanted) {
    for members in audio_groups(alternatives) {
        let Some(k) = starting_in(alternatives, &members, wanted) else {
            continue;
        };
        for (j, &i) in members.iter().enumerate() {
            alternatives[i].default = j == k;
        }
        alternatives[members[k]].autoselect = true;
    }
}

/// [`starting`] for the group whose renditions sit at `members` in
/// `alternatives`.
fn starting_in(
    alternatives: &[AlternativeMedia],
    members: &[usize],
    wanted: Wanted,
) -> Option<usize> {
    let group: Vec<&AlternativeMedia> = members.iter().map(|&i| &alternatives[i]).collect();
    starting(&group, wanted)
}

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
    let (members, k) = audio_groups(&alternatives)
        .into_iter()
        .find_map(|members| starting_in(&alternatives, &members, wanted).map(|k| (members, k)))?;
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

/// The audio renditions in `alternatives`, by group in the order each
/// group first appears, each group's renditions in playlist order.
fn audio_groups(alternatives: &[AlternativeMedia]) -> Vec<Vec<usize>> {
    let mut groups: Vec<(&str, Vec<usize>)> = Vec::new();
    for (i, a) in alternatives.iter().enumerate() {
        if a.media_type != AlternativeMediaType::Audio {
            continue;
        }
        match groups.iter_mut().find(|(id, _)| *id == a.group_id) {
            Some((_, members)) => members.push(i),
            None => groups.push((&a.group_id, vec![i])),
        }
    }
    groups.into_iter().map(|(_, members)| members).collect()
}

#[cfg(test)]
#[path = "audio_track_test.rs"]
mod tests;

#[cfg(test)]
#[path = "audio_track_prop_test.rs"]
mod prop_tests;
