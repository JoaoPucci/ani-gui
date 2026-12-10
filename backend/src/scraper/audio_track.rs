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
//! playlist's own choice. The rule takes the original audio to be
//! Japanese: for a show first made in another language, a dub play of
//! a group with that language and Japanese, and no English, starts on
//! the original.
//!
//! Two expressions of the one rule: [`start_on`] rewrites a parsed
//! master's flags, which the proxy serves to the built-in player, and
//! [`hint`] names the chosen rendition's language for a tool that
//! reads the upstream master itself and takes the language as a flag.
//!
//! Before either, [`dub_declared`] reads what a dub file's master says
//! of its audio at all: a track to start on, tracks all in Japanese,
//! tracks that say no language beside none in another, or nothing, its
//! audio riding in its variants.

use m3u8_rs::{AlternativeMedia, AlternativeMediaType};

#[path = "audio_track_declared.rs"]
mod declared;
#[path = "audio_track_hint.rs"]
mod hint;
#[path = "audio_track_language.rs"]
mod language;
pub use declared::{dub_declared, Declared};
pub use hint::{has_separate_audio, hint, AudioHint};
pub use language::spoken;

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
