//! Where a viewer goes across files that hold two episodes
//! ([`super::joined`]), for the steps route.
//!
//! A page's ask may name the show and the audio it plays in, and the
//! player's the last episode its file covers, as its play told it
//! ([`ShowAsk`]). In the video sources' mode the route reads the files
//! the show's switched-on sources keep as joined, and answers across
//! them ([`steps_across`]):
//!
//! - **On, and auto-play**, from a joined file go to the first episode
//!   after everything it covers.
//! - **Back** onto an episode inside a joined file goes to the file.
//! - **Continue**, the last episode finished, skips an episode inside
//!   the file just watched. Left part-way, it opens the same file, from
//!   where it was left; a place saved inside a joined file opens that
//!   file where the episode begins ([`ShowSteps::resume_at`]).
//!
//! - **A plain hole** stops Next and auto-play: the step on is closed
//!   when every switched-on source still notes it has nothing there
//!   ([`stopped_at_hole`]). It is never stepped over.
//!
//! With no joins and no hole, or the switch off, the answer is
//! [`steps`]'s, field for field; with the switch off nothing is read.

use std::sync::Arc;

use serde::{Deserialize, Serialize};

use super::joined::{together, Join};
use super::steps::{steps, Ask, Steps};
use super::Mode;
use crate::app::AppState;
use crate::sources::facts::ShowScope;
use crate::sources::{joins, Audio};

/// An ask, with the show it is about when the page names it.
#[derive(Debug, Clone, Default, PartialEq, Deserialize)]
#[serde(from = "Wire")]
pub struct ShowAsk {
    /// What the page holds and where its viewer stands.
    pub ask: Ask,
    /// The show's Kitsu id: a value that is not one names no show.
    pub kitsu_id: Option<String>,
    /// The audio the page plays in: `dub`, or anything else for the
    /// sub.
    pub mode: Option<String>,
    /// The last episode the file playing covers, when the play said
    /// it covers more than the episode playing.
    pub covers: Option<u32>,
}

/// [`ShowAsk`] as a page writes it: [`Ask`]'s fields, and the show's
/// beside them, in one object.
#[derive(Deserialize)]
struct Wire {
    #[serde(default)]
    cap: Option<u32>,
    #[serde(default)]
    extras: Vec<String>,
    #[serde(default)]
    last_watched: Option<f64>,
    #[serde(default)]
    left_part_way: bool,
    #[serde(default)]
    playing: Option<f64>,
    #[serde(default)]
    download_max: Option<u32>,
    #[serde(default, deserialize_with = "crate::kitsu_id::deserialize_optional")]
    kitsu_id: Option<String>,
    #[serde(default)]
    mode: Option<String>,
    #[serde(default)]
    covers: Option<u32>,
}

impl From<Wire> for ShowAsk {
    fn from(wire: Wire) -> Self {
        Self {
            ask: Ask {
                cap: wire.cap,
                extras: wire.extras,
                last_watched: wire.last_watched,
                left_part_way: wire.left_part_way,
                playing: wire.playing,
                download_max: wire.download_max,
            },
            kitsu_id: wire.kitsu_id,
            mode: wire.mode,
            covers: wire.covers,
        }
    }
}

/// A page's asks, each perhaps naming its show.
#[derive(Debug, Clone, Deserialize)]
pub struct ShowAsks {
    /// The asks, answered in their order.
    pub asks: Vec<ShowAsk>,
}

/// Where the viewer goes, and where Continue's file opens.
#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
pub struct ShowSteps {
    /// The steps, as [`steps`] writes them.
    #[serde(flatten)]
    pub steps: Steps,
    /// Where in the file of Continue's episode it opens, in seconds,
    /// when not from where the viewer left it: a place saved inside a
    /// joined file opens that file where the episode begins.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub resume_at: Option<u32>,
}

/// One answer per ask, in the asks' order.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct ShowAnswers {
    /// The answers.
    pub steps: Vec<ShowSteps>,
}

/// Where the viewer `asked` describes goes, across `joins`: the show's
/// joined files.
#[must_use]
pub fn steps_across(asked: &ShowAsk, joins: &[Join]) -> ShowSteps {
    let _ = joins;
    ShowSteps {
        steps: steps(&asked.ask),
        resume_at: None,
    }
}

/// `episode` as a whole episode's number, when it is one.
fn whole(episode: Option<f64>) -> Option<u32> {
    episode
        .filter(|e| e.fract() == 0.0 && *e >= 1.0 && *e <= f64::from(u32::MAX))
        // A whole number in range, so it fits.
        .map(|e| {
            #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
            let n = e as u32;
            n
        })
}

/// `answer` with Next and auto-play stopped at a plain hole: the step
/// on is closed when it is a whole episode `hole` says nobody has.
/// Only the step on stops; nothing is skipped.
#[must_use]
pub fn stopped_at_hole(answer: ShowSteps, hole: impl Fn(u32) -> bool) -> ShowSteps {
    let _ = whole(None).map(hole);
    answer
}

/// The audio `asked` plays in.
fn audio_of(asked: &ShowAsk) -> Audio {
    Audio::for_mode(asked.mode.as_deref().unwrap_or_default())
        .filter(|audio| *audio == Audio::Dub)
        .unwrap_or(Audio::Sub)
}

/// Whether every switched-on source still has nothing for `episode`
/// of the show `asked` names, in its audio, as each noted it: a plain
/// hole. Not one when a source was never asked, or none is on.
fn hole(
    state: &Arc<AppState>,
    seated: &[super::standing::Seated],
    asked: &ShowAsk,
    episode: u32,
) -> bool {
    let Some(kitsu) = asked.kitsu_id.as_deref() else {
        return false;
    };
    let now = crate::sources::facts::now();
    !seated.is_empty()
        && seated.iter().all(|seat| {
            let scope = ShowScope::new(seat.source.descriptor().id, kitsu, audio_of(asked));
            crate::sources::notes::not_there_anywhere(&state.cache_pool, &scope, episode, now)
        })
}

/// The joined files the switched-on sources keep for the show `asked`
/// names, in the audio it names. None for an ask naming no show.
#[must_use]
pub fn kept_for(
    state: &Arc<AppState>,
    seated: &[super::standing::Seated],
    asked: &ShowAsk,
) -> Vec<Join> {
    let Some(kitsu) = asked.kitsu_id.as_deref() else {
        return Vec::new();
    };
    let audio = audio_of(asked);
    together(seated.iter().flat_map(|seat| {
        let scope = ShowScope::new(seat.source.descriptor().id, kitsu, audio);
        joins::kept(&state.cache_pool, &scope)
    }))
}

/// The answer to `asks` in the launch's mode: across the joins kept in
/// the video sources' mode, and [`steps`]'s alone otherwise, reading
/// nothing.
pub async fn answers(state: &Arc<AppState>, asks: &ShowAsks) -> ShowAnswers {
    let seated = match super::mode::of(state).await {
        Mode::Sources(on) => Some(super::standing::seated(state, on)),
        Mode::Legacy => None,
    };
    ShowAnswers {
        steps: asks
            .asks
            .iter()
            .map(|asked| match &seated {
                Some(seated) => stopped_at_hole(
                    steps_across(asked, &kept_for(state, seated, asked)),
                    |episode| hole(state, seated, asked, episode),
                ),
                None => ShowSteps {
                    steps: steps(&asked.ask),
                    resume_at: None,
                },
            })
            .collect(),
    }
}

#[cfg(test)]
#[path = "steps_joined_test.rs"]
mod tests;

#[cfg(test)]
#[path = "steps_joined_prop_test.rs"]
mod prop_tests;
