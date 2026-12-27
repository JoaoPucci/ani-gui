//! Where a viewer goes across files that hold two episodes
//! ([`super::joined`]), for the steps route.
//!
//! A page's ask may name the show and the audio it plays in, and the
//! player's the last episode its file covers, as its play told it
//! ([`ShowAsk`]). In the video sources' mode the route reads the files
//! the show's switched-on sources keep as joined, but a file holding a
//! later episode a switched-on source is known to hold on its own
//! ([`stepped`]), and answers across them ([`steps_across`]); so the
//! steps below that land in such a file land on that episode instead:
//!
//! - **On, and auto-play**, go past the file playing as far as its play
//!   said (`covers`), over another source's file that holds its
//!   episode: one its play found holding the episode alone (`covers`
//!   the episode itself) steps onto the next. A play that said nothing
//!   steps on as without joins: its file may hold its episode alone.
//!   From an episode no kept file holds, an extra beside them (1.5
//!   beside a file of 1 and 2), a step that would land inside a file
//!   goes past it, to 3, as Back from 3 goes onto the file: 2 plays in
//!   the file, opened by the viewer, even where another source lists 2
//!   apart. With nothing after the file the step is closed, as at a
//!   show's end.
//! - **Back** onto an episode inside a joined file goes to the file.
//! - **Continue**, the last episode finished, goes on as without joins:
//!   finishing a file that holds several records the last of them, so
//!   the history is read as saying how far the file watched went. From
//!   an extra beside a file, it goes past the file as Next does, or
//!   with nothing after it plays the extra again. Left part-way, it
//!   opens the same file, from where it was left; a place saved inside
//!   a joined file opens that file where the episode begins
//!   ([`ShowSteps::resume_at`]).
//!
//! - **A plain hole** stops Next and auto-play: the step on is closed
//!   when every switched-on source still notes it has nothing there
//!   ([`stopped_at_hole`]). It is never stepped over.
//!
//! With no joins and no hole, or the switch off, the steps are
//! [`steps`]'s, field for field; with the switch off nothing is read.
//!
//! - **What it rests on lapsing** is counted as no change of what the
//!   route reads ([`crate::sources::kept_revision`]): a kept row's
//!   lifetime runs out with nothing written. So the answer is read
//!   again as the rows it read will read at each moment one of them
//!   lapses ([`crate::cache::as_of`]), and says to ask again at the
//!   first moment that changes it (`recheck_in`).

use serde::{Deserialize, Serialize};

use super::joined::{next_across, opened_at, previous_onto, together, Join};
use super::resume::{extra_numbers, step_allowed, Around, Step};
use super::steps::{steps, Ask, Steps};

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
    /// The last episode the file playing covers, when its play said:
    /// the episode playing itself for a file it found holding that
    /// episode alone.
    pub covers: Option<u32>,
    /// The copy of the show the page plays, as its play names it:
    /// `None` for none named.
    pub version: Option<String>,
}

impl ShowAsk {
    /// The show whose kept files and holes the ask reads: the one it
    /// names, when the page plays the numbered copy, which is all the
    /// walk notes and joins. That is a page naming no copy, which a
    /// play through the sources plays as the numbered one, or the
    /// standard copy. None for another copy, or one not read.
    #[must_use]
    pub fn kept_show(&self) -> Option<&str> {
        let standard = crate::commands::play_native_versions::VersionKind::Standard.as_str();
        match self.version.as_deref() {
            None => self.kitsu_id.as_deref(),
            Some(copy) if copy == standard => self.kitsu_id.as_deref(),
            Some(_) => None,
        }
    }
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
    #[serde(default)]
    version: Option<String>,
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
            version: wire.version,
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
    /// How long, in seconds, the answer holds before a page asks it
    /// again, when it read something that lapses: a step on a plain
    /// hole closed, on notes that answer for an hour, or a kept row
    /// whose lapsing changes the answer, at the first such lapse.
    /// `None` holds as long as the page asks the same.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub recheck_in: Option<u32>,
    /// Whether the step on is closed because the episode it goes to is
    /// a plain hole ([`stopped_at_hole`]): the player says so when
    /// auto-play stops before it. Written only when it is.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub next_held: bool,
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
    let ask = &asked.ask;
    let plain = steps(ask);
    let mut all = joins.to_vec();
    // The file playing, as far as its play said it goes.
    let mut playing_file = Vec::new();
    if let (Some(playing), Some(last)) = (whole(ask.playing), asked.covers) {
        // The file playing goes as far as its play said, over another
        // source's file that holds one of its episodes.
        // A file its play found holding its episode alone goes over
        // another source's too.
        if last >= playing {
            all.retain(|join| join.last < playing || last < join.first);
        }
        if last > playing {
            let file = Join {
                first: playing,
                last,
                secs: 0,
                split: 0,
            };
            all.push(file);
            playing_file.push(file);
        }
    }
    let around = match (plain.around, ask.playing) {
        (Some(around), Some(playing)) => Some(across(
            around,
            playing,
            ask,
            (&playing_file, &together(all)),
        )),
        _ => plain.around,
    };
    let (episode, resume_at) = resumed(ask, plain.resume.episode, &together(joins.to_vec()));
    ShowSteps {
        steps: Steps {
            resume: super::steps::Resume { episode },
            around,
            ..plain
        },
        resume_at,
        recheck_in: None,
        next_held: false,
    }
}

/// `around`, the steps without joins from `playing`: on past `on`, the
/// file playing as far as its play said, or, from an episode no file
/// of `back` holds, past any of them ([`next_across`]); and back onto
/// any of `back`, every file kept besides.
fn across(around: Around, playing: f64, ask: &Ask, (on, back): (&[Join], &[Join])) -> Around {
    let next = next_across(on, back, playing, around.next.episode);
    let previous = previous_onto(back, around.previous.episode);
    let extras = extra_numbers(&ask.extras);
    Around {
        previous: if previous == around.previous.episode {
            around.previous
        } else {
            Step {
                episode: previous,
                open: previous >= 1.0,
            }
        },
        next: if next == around.next.episode {
            around.next
        } else {
            Step {
                episode: next,
                open: step_allowed(next, ask.cap, &extras),
            }
        },
    }
}

/// Continue's episode across `joins`, from `plain`, its episode without
/// them, with where its file opens when not where it was left.
fn resumed(ask: &Ask, plain: f64, joins: &[Join]) -> (f64, Option<u32>) {
    // An episode finished: the history recorded the last episode of the
    // file watched, so the next is still to watch, whatever file a
    // source keeps it in.
    let moved_on = !ask.left_part_way && ask.last_watched.is_some_and(|last| last != plain);
    match ask.last_watched {
        Some(last) if moved_on => (past_from_extra(last, plain, ask.cap, joins), None),
        _ => opened_at(joins, plain),
    }
}

/// Continue's `plain` after `last` finished, across `joins`: from an
/// episode no file holds (an extra listed beside them), past the file
/// `plain` lands inside, as Next goes ([`next_across`]); with nothing
/// after that file under `cap`, `last` again, as a show's last episode
/// is watched again. Otherwise `plain`.
fn past_from_extra(last: f64, plain: f64, cap: Option<u32>, joins: &[Join]) -> f64 {
    let past = next_across(&[], joins, last, plain);
    if past == plain {
        plain
    } else if cap.is_some_and(|cap| past > f64::from(cap)) {
        last
    } else {
        past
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

/// How long an answer a plain hole closed holds before a page asks it
/// again, in seconds: the notes it read lapse within the hour, and the
/// route reads only what this machine keeps.
pub const HOLE_RECHECK_SECS: u32 = 60;

#[path = "steps_joined_read.rs"]
mod read;
pub use read::{alone_for, answers, kept_for, stepped, stopped_at_hole};

#[cfg(test)]
#[path = "steps_joined_test.rs"]
mod tests;

#[cfg(test)]
#[path = "steps_joined_prop_test.rs"]
mod prop_tests;
