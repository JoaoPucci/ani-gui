//! Where a viewer goes next in a show: the episode Continue plays,
//! the steps the player offers around an episode, the range a
//! download opens on, and what is known of the other audio.
//!
//! These are the renderer's rules, moved here rule for rule
//! (`frontend/src/lib/play/next-episode.ts`, `episode-step.ts`,
//! `episode-number.ts`, `other-audio.ts` and
//! `download/default-range.ts`), and held to the renderer's own
//! cases. Each is a pure reading of what it is handed. None of them
//! substitutes: Continue's episode is the one the viewer's history
//! leads to, whether or not it can be played now, and saying that it
//! cannot is the caller's ([`super::merge`]).
//!
//! An episode is a number as the renderer carries it: a whole
//! episode, or a fractional extra listed beside one (a `7.5` recap).

use serde::Serialize;

/// Where a default download range ends when no count is known: short,
/// so a stray count cannot start a long run.
pub const DOWNLOAD_FALLBACK_END: u32 = 10;

/// Whether `episode` is a whole episode.
fn whole(episode: f64) -> bool {
    episode.fract() == 0.0
}

/// Whether `episode` is an episode at all: a number past zero.
fn names_an_episode(episode: f64) -> bool {
    episode.is_finite() && episode > 0.0
}

/// The episode a history row names, read by the number it starts
/// with: a recap's `7.5` is 7.5, and a range-shaped row (`1-12`) is
/// its first episode. `None` when the row opens with no number past
/// zero.
#[must_use]
pub fn history_episode(raw: &str) -> Option<f64> {
    let text = raw.trim_start_matches(|c: char| c.is_whitespace() || c == '\u{feff}');
    let digits = |s: &str| s.bytes().take_while(u8::is_ascii_digit).count();
    let lead = digits(text);
    if lead == 0 {
        return None;
    }
    // A fraction counts only with a digit after the point.
    let fraction = text[lead..]
        .strip_prefix('.')
        .map(digits)
        .filter(|n| *n > 0)
        .map_or(0, |n| n + 1);
    text[..lead + fraction]
        .parse::<f64>()
        .ok()
        .filter(|episode| names_an_episode(*episode))
}

/// The listed extras beside the same whole episode as `extra`.
fn siblings(extra: f64, extras: &[f64]) -> impl Iterator<Item = f64> + '_ {
    let anchor = extra.floor();
    extras
        .iter()
        .copied()
        .filter(move |e| !whole(*e) && e.floor() == anchor)
}

/// The episode after `episode`: one more for a whole episode; for a
/// fractional extra, the listed extra after it beside the same
/// episode, else the whole episode above.
#[must_use]
pub fn next_episode(episode: f64, extras: &[f64]) -> f64 {
    if whole(episode) {
        return episode + 1.0;
    }
    siblings(episode, extras)
        .filter(|e| *e > episode)
        .fold(None, |least: Option<f64>, e| {
            Some(least.map_or(e, |l| l.min(e)))
        })
        .unwrap_or_else(|| episode.ceil())
}

/// The episode before `episode`: one less for a whole episode; for a
/// fractional extra, the listed extra before it beside the same
/// episode, else the whole episode below. May be zero, which is no
/// episode.
#[must_use]
pub fn previous_episode(episode: f64, extras: &[f64]) -> f64 {
    if whole(episode) {
        return episode - 1.0;
    }
    siblings(episode, extras)
        .filter(|e| *e < episode)
        .fold(None, |most: Option<f64>, e| {
            Some(most.map_or(e, |m| m.max(e)))
        })
        .unwrap_or_else(|| episode.floor())
}

/// Whether a step to `target` stays among what can be played: up to
/// `cap` (no cap is no bound), or onto one of the listed `extras`.
#[must_use]
pub fn step_allowed(target: f64, cap: Option<u32>, extras: &[f64]) -> bool {
    cap.is_none_or(|cap| target <= f64::from(cap)) || extras.contains(&target)
}

/// The listed extra tags as numbers, dropping any that names no
/// episode.
#[must_use]
pub fn extra_numbers(tags: &[String]) -> Vec<f64> {
    tags.iter()
        .filter_map(|tag| tag.trim().parse::<f64>().ok())
        .filter(|episode| names_an_episode(*episode))
        .collect()
}

/// The episode Continue plays.
///
/// With no history, or a last episode that names none, episode 1.
/// The last watched episode again when it was left part-way.
/// Otherwise the episode after it, unless a cap is known and that
/// would pass it: then the last watched episode again (a finished
/// show replays its last episode, a film replays). With no cap the
/// next episode is taken as it comes.
#[must_use]
pub fn resume(last_watched: Option<f64>, cap: Option<u32>, left_part_way: bool) -> f64 {
    let Some(last) = last_watched.filter(|last| names_an_episode(*last)) else {
        return 1.0;
    };
    if left_part_way {
        return last;
    }
    let next = next_episode(last, &[]);
    match cap {
        Some(cap) if next > f64::from(cap) => last,
        _ => next,
    }
}

/// The steps offered around an episode.
#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
pub struct Around {
    /// The episode a step back plays. `None` at the first episode.
    pub previous: Option<f64>,
    /// The episode a step forward plays. `None` when it would pass
    /// the cap and land on no listed extra.
    pub next: Option<f64>,
}

/// The steps the player offers around `playing`, among `extras` and
/// up to `cap`.
#[must_use]
pub fn around(playing: f64, cap: Option<u32>, extras: &[f64]) -> Around {
    let previous = previous_episode(playing, extras);
    let next = next_episode(playing, extras);
    Around {
        previous: (previous >= 1.0).then_some(previous),
        next: step_allowed(next, cap, extras).then_some(next),
    }
}

/// A run of whole episodes, both ends included.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub struct Span {
    /// The first episode.
    pub from: u32,
    /// The last episode.
    pub to: u32,
}

/// The range a download opens on: the whole show when its count is
/// known, else 1 to [`DOWNLOAD_FALLBACK_END`]. Never empty.
#[must_use]
pub fn download(max_episode: Option<u32>) -> Span {
    Span {
        from: 1,
        to: max_episode.unwrap_or(DOWNLOAD_FALLBACK_END).max(1),
    }
}

/// What is kept of a show in the other audio.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Other {
    /// Whether the show can be played in it.
    pub available: bool,
    /// How many whole episodes of it can, when a count is kept.
    pub count: Option<u32>,
}

/// What is known of the other audio. `None` claims nothing.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub struct OtherAudio {
    /// Whether the other audio has the show at all.
    pub show: Option<bool>,
    /// Whether it has the episode asked about.
    pub episode: Option<bool>,
}

/// What `other`, the kept answer for the other audio, says of the
/// show and of `episode`. `None` for `other` is no kept answer, and
/// claims nothing.
///
/// The show: there on any positive answer, unless its count is zero;
/// not there on a negative one. The episode: there only on a count
/// that covers it, which a fractional extra's never does; not there
/// when the other audio has nothing, or its count stops short.
#[must_use]
pub fn other_audio(other: Option<Other>, episode: Option<f64>) -> OtherAudio {
    let Some(other) = other else {
        return OtherAudio {
            show: None,
            episode: None,
        };
    };
    if !other.available {
        return OtherAudio {
            show: Some(false),
            episode: Some(false),
        };
    }
    let covered = match (other.count, episode) {
        (Some(count), Some(episode)) if whole(episode) => Some(episode <= f64::from(count)),
        _ => None,
    };
    OtherAudio {
        show: (other.count != Some(0)).then_some(true),
        episode: covered,
    }
}

#[cfg(test)]
#[path = "resume_test.rs"]
mod tests;

#[cfg(test)]
#[path = "resume_prop_test.rs"]
mod prop_tests;
