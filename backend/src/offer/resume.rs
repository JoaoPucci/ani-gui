//! Where a viewer goes next in a show: the episode Continue plays,
//! the steps the player offers around an episode, the range a
//! download opens on, and what is known of the other audio.
//!
//! These were the renderer's rules, moved here rule for rule, and are
//! held to the renderer's own cases from when it worked them out
//! (`tests/fixtures/steps/vectors.json`, [`super::steps`]); the pages
//! read them through `POST /api/availability/steps`. Each is a pure
//! reading of what it is handed. None of them
//! substitutes: Continue's episode is the one the viewer's history
//! leads to, whether or not it can be played now.
//!
//! An episode is a number as the renderer carries it: a whole
//! episode, or a fractional extra listed beside one (a `7.5` recap).

use serde::Serialize;

/// Where a default download range ends when no count is known: short,
/// so a stray count cannot start a long run.
pub const DOWNLOAD_FALLBACK_END: u32 = 10;

#[path = "resume_number.rs"]
mod number;
#[path = "resume_steps.rs"]
mod steps;

pub use number::{extra_numbers, history_episode};
use number::{names_an_episode, whole};
pub use steps::{next_episode, previous_episode, step_allowed};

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

/// One step from the episode playing.
#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
pub struct Step {
    /// The episode the step goes to. Named even where the step is
    /// closed, as the player names it on a button it disables: zero
    /// before episode 1.
    pub episode: f64,
    /// Whether the step may be taken.
    pub open: bool,
}

/// The steps either side of the episode playing.
#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
pub struct Around {
    /// The step back.
    pub previous: Step,
    /// The step forward.
    pub next: Step,
}

/// The steps the player offers around `playing`, among `extras` and
/// up to `cap`: back to the episode before, open when that is an
/// episode; on to the one after, open when it stays among what can be
/// played.
#[must_use]
pub fn around(playing: f64, cap: Option<u32>, extras: &[f64]) -> Around {
    let previous = previous_episode(playing, extras);
    let next = next_episode(playing, extras);
    Around {
        previous: Step {
            episode: previous,
            open: previous >= 1.0,
        },
        next: Step {
            episode: next,
            open: step_allowed(next, cap, extras),
        },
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
