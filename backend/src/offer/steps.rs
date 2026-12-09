//! Where a viewer goes from where they stand in a show, read from
//! what a page holds of it.
//!
//! The pages draw a show from the check's answer: how far it can be
//! played, the extras listed beside its whole episodes, and the cap
//! they draw with. Where the viewer goes from there moves on its own
//! time: the history row that says what was watched is read beside
//! the check and read again after it, a position kept part-way is
//! the renderer's, the airing count lands later, and the player
//! steps from episode to episode without asking the check again. So
//! a page asks this whenever any of it changes, and the check is not
//! asked again for it: asked again, the released check would ask the
//! provider again for an answer it does not keep.
//!
//! [`steps`] reads nothing and keeps nothing. It is the same in both
//! of the app's ways of finding video: what differs between them is
//! the answer the page holds, which it hands over as it drew it.
//! Each rule is [`super::resume`]'s.

use serde::{Deserialize, Serialize};

use super::resume::{self, OtherAudio, Span};
use crate::commands::availability::{AvailabilityBatchArgs, AvailabilityBatchResponse};

/// What a page holds of a show, and where its viewer stands in it.
#[derive(Debug, Clone, Default, PartialEq, Deserialize)]
pub struct Ask {
    /// The cap the page draws with: how far the show can be played,
    /// as the page counts it. `None` is no bound.
    #[serde(default)]
    pub cap: Option<u32>,
    /// The extras the check listed beside the whole episodes, as it
    /// wrote them.
    #[serde(default)]
    pub extras: Vec<String>,
    /// The last episode the viewer's history names, read by the page
    /// from its row. `None` with no history, or a row that names no
    /// episode.
    #[serde(default)]
    pub last_watched: Option<f64>,
    /// Whether that episode was left part-way, its position kept.
    #[serde(default)]
    pub left_part_way: bool,
    /// The episode playing, on a page that plays one.
    #[serde(default)]
    pub playing: Option<f64>,
    /// How far a download may go, as the page counts it. `None` when
    /// it does not know.
    #[serde(default)]
    pub download_max: Option<u32>,
}

/// The episode Continue plays.
#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
pub struct Resume {
    /// The episode.
    pub episode: f64,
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

/// Where the viewer goes from where they stand.
#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
pub struct Steps {
    /// The episode Continue plays.
    pub resume: Resume,
    /// The steps either side of the episode playing, when the page
    /// plays one.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub around: Option<Around>,
    /// The range a download opens on.
    pub download: Span,
}

/// Where the viewer `ask` describes goes from where they stand.
#[must_use]
pub fn steps(ask: &Ask) -> Steps {
    let extras = resume::extra_numbers(&ask.extras);
    Steps {
        resume: Resume {
            episode: resume::resume(ask.last_watched, ask.cap, ask.left_part_way),
        },
        around: ask.playing.map(|playing| around(playing, ask.cap, &extras)),
        download: resume::download(ask.download_max),
    }
}

/// The steps either side of `playing`, among `extras` and up to
/// `cap`: back to the episode before, open when that is an episode;
/// on to the one after, open when it stays among what can be played.
fn around(playing: f64, cap: Option<u32>, extras: &[f64]) -> Around {
    let previous = resume::previous_episode(playing, extras);
    let next = resume::next_episode(playing, extras);
    Around {
        previous: Step {
            episode: previous,
            open: previous >= 1.0,
        },
        next: Step {
            episode: next,
            open: resume::step_allowed(next, cap, extras),
        },
    }
}

/// What a page asks of where its viewers go: one ask per show, or
/// per place in one.
#[derive(Debug, Clone, Deserialize)]
pub struct Asks {
    /// The asks, answered in their order.
    pub asks: Vec<Ask>,
}

/// One answer per ask, in the asks' order.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Answers {
    /// The answers.
    pub steps: Vec<Steps>,
}

/// [`steps`] for every ask of `asks`.
#[must_use]
pub fn answers(asks: &Asks) -> Answers {
    Answers {
        steps: asks.asks.iter().map(steps).collect(),
    }
}

/// What a page asks of the other audio: the show, the audio it plays
/// in, and the episode it is about, when it is about one.
#[derive(Debug, Clone, Deserialize)]
pub struct OtherAudioAsk {
    /// The show's Kitsu id, read as the batch reads one: a value
    /// that is not an id names no show, and claims nothing.
    #[serde(deserialize_with = "crate::kitsu_id::deserialize_optional")]
    pub kitsu_id: Option<String>,
    /// The audio played: `dub`, or anything else for the sub, as the
    /// play reads it.
    pub mode: String,
    /// The episode asked about. `None` for none, as a range download
    /// names none.
    #[serde(default)]
    pub episode: Option<f64>,
}

impl OtherAudioAsk {
    /// The batch read of the other audio of the show asked about:
    /// what is kept, asking nobody.
    #[must_use]
    pub fn batch(&self) -> AvailabilityBatchArgs {
        let other = if self.mode == "dub" { "sub" } else { "dub" };
        AvailabilityBatchArgs {
            kitsu_ids: self.kitsu_id.iter().cloned().collect(),
            mode: other.to_owned(),
        }
    }

    /// What `kept`, the batch read's answer, says of the other audio
    /// of the show and the episode asked about.
    #[must_use]
    pub fn answer(&self, kept: &AvailabilityBatchResponse) -> OtherAudio {
        let other = self.kitsu_id.as_ref().and_then(|id| {
            kept.cached.get(id).map(|available| resume::Other {
                available: *available,
                count: kept.playable_episode_counts.get(id).copied(),
            })
        });
        resume::other_audio(other, self.episode)
    }
}

#[cfg(test)]
#[path = "steps_test.rs"]
mod tests;

#[cfg(test)]
#[path = "steps_prop_test.rs"]
mod prop_tests;
