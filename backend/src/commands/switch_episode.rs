//! The episode "Switch to it now" opens on the show the viewer picked
//! for a Continue card.
//!
//! A switch plays the pick's own stream. It used to open the card's
//! episode, from the point playing; when the viewer had watched the
//! pick further on its own, that watch took the pick's row back, and
//! Continue Watching offered an episode the viewer was past. Progress
//! never moves back now: where the pick's own row stands, by the app's
//! Continue rule (the next episode, the last one again when it was left
//! part-way or when it is the last one available — Kitsu's count capped
//! at the episodes aired, as the renderer sends it — and an extra going
//! on to the whole episode above it: [`crate::offer::resume::resume`]),
//! is opened when it is past the card's episode. The streaming source's
//! own count, which Home's Continue also caps at, is not read: it takes
//! a request to the provider. A pick whose next episode is aired but
//! not on the source yet fails the switch rather than open an earlier
//! episode. Less, the same or no
//! progress of its own keeps the card's episode, as before.
//!
//! The pick's own row is the one its Kitsu id finds in the history, by
//! the rule the detail page resumes from
//! ([`crate::commands::history::history_by_kitsu`]), less the rows of
//! the card's own listing: the card's line was just named for the pick,
//! and its episode is the one playing, not the pick's progress. Which
//! of the pick's episodes were left part-way is what only the renderer
//! keeps (the positions stay on this computer), and arrives as facts.
//!
//! With the video sources on, a source can keep a file as holding two
//! of Kitsu's episodes ([`crate::offer::joined`]), and a place in the
//! later of them opens in that file, unless a switched-on source is
//! known to hold that episode on its own
//! ([`crate::offer::steps_joined::alone_for`]), when it opens on its
//! own. A switch opens the place it names, the pick's own or the
//! card's, as Continue opens a place there: in that file, at its first
//! episode, where the place's episode begins (`opens`). It reads the
//! joins as the steps route does for Continue
//! ([`crate::offer::steps_joined::kept_for`]): those of the pick's
//! switched-on sources, for the numbered copy, in the audio the
//! pick plays. Which episode's place is opened is the rule above in
//! both modes, but for one place: a pick finished at an extra beside a
//! file, 1.5 beside a file of 1 and 2, goes past the file to 3, as its
//! Continue does, rather than to 2, inside the file (to 2 where a
//! source is known to hold 2 on its own); with nothing after the file,
//! it opens the extra again, as its Continue does.
//! Any other finished episode goes on to the next as without joins,
//! as Continue does, and a hole or an episode held back changes nothing:
//! Continue names it, and a switch to it fails as a play of it does.
//! With the switch off nothing past the history is read.

use std::sync::Arc;

use serde::{Deserialize, Serialize};

use crate::app::AppState;
use crate::error::Result;
use crate::offer::steps::Ask;
use crate::offer::steps_joined::ShowAsk;
use crate::offer::Mode;

/// A request for the episode a switch to `pick` opens.
#[derive(Debug, Clone, Deserialize)]
pub struct SwitchArgs {
    /// The Kitsu id of the show picked.
    pub pick: String,
    /// The card's history row.
    pub card: String,
    /// The episode playing on the card's session.
    pub episode: f64,
    /// The pick's last episode available: Kitsu's count, capped at the
    /// episodes aired for a show still airing, when known.
    #[serde(default)]
    pub episode_count: Option<u32>,
    /// The pick's episodes with a kept position: left part-way.
    #[serde(default)]
    pub part_way: Vec<f64>,
    /// The audio the pick plays in: `dub`, or anything else for the
    /// sub, as the steps route reads it.
    #[serde(default)]
    pub mode: Option<String>,
    /// The copy of the pick its play names: `None` for none named.
    #[serde(default)]
    pub version: Option<String>,
}

/// Where a switch opens the pick.
#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
pub struct SwitchEpisode {
    /// The pick's own episode, further than the card's; `None` keeps
    /// the card's episode and point.
    pub episode: Option<f64>,
    /// The file the switch opens for the place it names, when that
    /// place lies inside a file a source keeps as holding it after an
    /// earlier episode.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub opens: Option<Opens>,
    /// The last episode of the video the switch's play asks for, when a
    /// source keeps that video as holding the episodes after it too: the
    /// player names it for all of them.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub holds_to: Option<f64>,
}

/// A file that holds the episode a switch opens after an earlier one.
#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
pub struct Opens {
    /// The file's first episode: the one its play asks for.
    pub episode: f64,
    /// Where in the file the episode opened begins, in seconds.
    pub at: u32,
}

/// The episode Continue opens for a show last watched at `own`: the
/// app's Continue rule, as the pages read it.
fn resume(own: f64, cap: Option<u32>, part_way: &[f64]) -> f64 {
    crate::offer::resume::resume(Some(own), cap, part_way.contains(&own))
}

/// The pick's own episode a switch from the card's `card_episode`
/// opens, when its own row stands at `own` and Continue would take it
/// past the card's; `None` keeps the card's episode.
#[must_use]
pub fn switch_episode(
    card_episode: f64,
    own: Option<f64>,
    cap: Option<u32>,
    part_way: &[f64],
) -> Option<f64> {
    let opened = resume(own?, cap, part_way);
    (opened > card_episode).then_some(opened)
}

/// `switch_among` with no episode known to be held on its own: what
/// the tests of the switch across joins ask.
#[cfg(test)]
#[must_use]
pub fn switch_across(
    card_episode: f64,
    own: Option<f64>,
    cap: Option<u32>,
    part_way: &[f64],
    joins: &[crate::offer::joined::Join],
) -> SwitchEpisode {
    switch_among(card_episode, own, cap, part_way, joins, &[])
}

/// Where a switch from the card's `card_episode` opens the pick, its
/// own row at `own`, across `joins`, the files the pick's switched-on
/// sources keep as holding two episodes, with `alone` the later
/// episodes of those files a switched-on source is known to hold on
/// its own ([`crate::offer::steps_joined::alone_for`]).
#[must_use]
pub fn switch_among(
    card_episode: f64,
    own: Option<f64>,
    cap: Option<u32>,
    part_way: &[f64],
    joins: &[crate::offer::joined::Join],
    alone: &[u32],
) -> SwitchEpisode {
    // The files a step reads: none holding a later episode a source is
    // known to hold alone, which is opened on its own.
    let stepped = crate::offer::joined::standing(joins, alone);
    // Continue for the pick's own row, across the joins.
    let continued = own.map(|own| {
        let asked = continue_ask(own, cap, part_way.contains(&own));
        crate::offer::steps_joined::steps_across(&asked, &stepped)
    });
    // Where Continue opens an episode on its own, that episode: the
    // rule's, or past a file from an extra finished beside it. Where it
    // opens a file at a later episode, the rule's: that later episode.
    let episode = match continued {
        Some(continued) if continued.resume_at.is_none() => {
            Some(continued.steps.resume.episode).filter(|place| *place > card_episode)
        }
        _ => switch_episode(card_episode, own, cap, part_way),
    };
    let (first, at) = match (episode, continued) {
        // The pick's own place, opened as Continue opens it.
        (Some(_), Some(continued)) => (continued.steps.resume.episode, continued.resume_at),
        // The card's place, in the file of the pick that holds it.
        _ => crate::offer::joined::opened_at(&stepped, card_episode),
    };
    // The video the play asks for is the file that begins at `first`,
    // when a source keeps one as holding the episodes after it too.
    let holds_to = joins
        .iter()
        .find(|join| f64::from(join.first) == first)
        .map(|join| f64::from(join.last));
    SwitchEpisode {
        episode,
        opens: at.map(|at| Opens { episode: first, at }),
        holds_to,
    }
}

/// Continue's question for a show last watched at `own`, as a page
/// asks it.
fn continue_ask(own: f64, cap: Option<u32>, left_part_way: bool) -> ShowAsk {
    ShowAsk {
        ask: Ask {
            cap,
            last_watched: Some(own),
            left_part_way,
            ..Ask::default()
        },
        ..ShowAsk::default()
    }
}

/// Where a switch to `args.pick` from the card `args.card` opens it.
///
/// In the video sources' mode, across the files the pick's switched-on
/// sources keep as holding two episodes, in the audio and copy its play
/// names, as the steps route reads them for Continue
/// ([`crate::offer::steps_joined::kept_for`]). On the released path
/// nothing is read past the history, and the answer is
/// [`switch_episode`]'s.
///
/// # Errors
/// A pick that is no Kitsu id, and the errors of reading the history
/// with the caches it is read with
/// ([`crate::commands::history::history_by_kitsu_except`]): a switch
/// that cannot tell where the pick stands does not guess. The joined
/// files are read as the steps route reads them: one that cannot be
/// read is none.
pub async fn plan(state: &Arc<AppState>, args: &SwitchArgs) -> Result<SwitchEpisode> {
    let kitsu_id = crate::kitsu_id::require(&args.pick)?;
    let own = crate::commands::history::history_by_kitsu_except(state, kitsu_id, |row| {
        crate::commands::history_link::card_listing(&args.card, row)
    })?;
    let own = own.and_then(|r| crate::offer::resume::history_episode(&r.ep_no));
    let joins = match crate::offer::mode::of(state).await {
        Mode::Sources(on) => {
            let seated = crate::offer::standing::seated(state, on);
            let asked = ShowAsk {
                kitsu_id: Some(kitsu_id.to_owned()),
                mode: args.mode.clone(),
                version: args.version.clone(),
                ..ShowAsk::default()
            };
            let reading = crate::cache::as_of::Reading::now(&state.cache_pool);
            let kept = crate::offer::steps_joined::kept_for(&reading, &seated, &asked);
            let alone =
                crate::offer::steps_joined::alone_for((state, &reading), &seated, &asked, &kept);
            (kept, alone)
        }
        Mode::Legacy => (Vec::new(), Vec::new()),
    };
    Ok(switch_among(
        args.episode,
        own,
        args.episode_count,
        &args.part_way,
        &joins.0,
        &joins.1,
    ))
}

#[cfg(test)]
#[path = "switch_episode_test.rs"]
mod tests;
