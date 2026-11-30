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
//! on to the whole episode above it: `frontend/src/lib/play/next-episode.ts`),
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
//! While extras cannot play (hianime, which they play through, is
//! down), a pick left on an extra opens the regular episode after it,
//! as a Continue card does ([`without_hidden_extra`]).

use serde::{Deserialize, Serialize};

use crate::app::AppState;
use crate::error::Result;

/// A request for the episode a switch to `pick` opens.
#[derive(Debug, Clone, Deserialize)]
pub struct SwitchArgs {
    /// The Kitsu id of the show picked.
    pub pick: String,
    /// The card's history row.
    pub card: String,
    /// The episode playing on the card's session.
    pub episode: f64,
    /// The pick's last episode available as the detail page's Continue
    /// reads it: Kitsu's count, capped at the episodes AniList says aired
    /// whatever the show's state, when known.
    #[serde(default)]
    pub episode_count: Option<u32>,
    /// The pick's episodes with a kept position: left part-way.
    #[serde(default)]
    pub part_way: Vec<f64>,
    /// The count the direct route lists the pick to: a show on air to
    /// the episodes aired, held to Kitsu's count, any other to Kitsu's
    /// count. What is past it plays only through hianime
    /// ([`without_hidden_extra`]); unknown, nothing is.
    #[serde(default)]
    pub route_count: Option<u32>,
}

/// Where a switch opens the pick.
#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
pub struct SwitchEpisode {
    /// The pick's own episode, further than the card's; `None` keeps
    /// the card's episode and point.
    pub episode: Option<f64>,
}

/// The episode a row's `ep_no` names, as the history reads it (the
/// renderer's `parseHistoryEpisode`): its leading number, a fraction
/// included when a dot and digits follow (`7.5`, the first of a range
/// `1-12`), `None` for no positive episode.
#[must_use]
pub fn row_episode(ep_no: &str) -> Option<f64> {
    let text = ep_no.trim_start();
    let whole = text.chars().take_while(char::is_ascii_digit).count();
    if whole == 0 {
        return None;
    }
    let rest = &text[whole..];
    let frac = rest
        .strip_prefix('.')
        .map_or(0, |r| r.chars().take_while(char::is_ascii_digit).count());
    let end = if frac > 0 { whole + 1 + frac } else { whole };
    text[..end].parse::<f64>().ok().filter(|n| *n > 0.0)
}

/// The episode Continue opens for a show last watched at `own`.
fn resume(own: f64, cap: Option<u32>, part_way: &[f64]) -> f64 {
    if part_way.contains(&own) {
        return own;
    }
    let next = if own.fract() == 0.0 {
        own + 1.0
    } else {
        own.ceil()
    };
    match cap {
        Some(cap) if next > f64::from(cap) => own,
        _ => next,
    }
}

/// `episode`, unless extras cannot play and it is an extra (not a whole
/// episode from 1) — then the regular episode after it, held to `cap`,
/// Continue's, and to `route_count` where each is known — or a whole
/// episode past a known `route_count` ([`SwitchArgs::route_count`]) —
/// then that count, the
/// last regular episode. The renderer's `withoutHiddenExtra`
/// (`frontend/src/lib/play/extra-fallback.ts`).
#[must_use]
pub fn without_hidden_extra(
    episode: f64,
    cap: Option<u32>,
    (extras_hidden, route_count): (bool, Option<u32>),
) -> f64 {
    if !extras_hidden || !episode.is_finite() {
        return episode;
    }
    if episode.fract() == 0.0 && episode >= 1.0 {
        // A whole episode past the count plays only through hianime too:
        // the last regular one instead, when the count is known.
        return match route_count {
            Some(count) if count >= 1 && episode > f64::from(count) => f64::from(count),
            _ => episode,
        };
    }
    let next = if episode.fract() == 0.0 {
        1.0
    } else {
        episode.ceil().max(1.0)
    };
    // Held to Continue's cap, and to the route's count where it is known:
    // an episode past it plays only through hianime too.
    let held = match cap {
        Some(cap) if cap >= 1 => next.min(f64::from(cap)),
        _ => next,
    };
    match route_count {
        Some(count) if count >= 1 => held.min(f64::from(count)),
        _ => held,
    }
}

/// The pick's own episode a switch from the card's `card_episode`
/// opens, when its own row stands at `own` and Continue would take it
/// past the card's; `None` keeps the card's episode.
#[cfg(test)]
#[must_use]
pub fn switch_episode(
    card_episode: f64,
    own: Option<f64>,
    cap: Option<u32>,
    part_way: &[f64],
) -> Option<f64> {
    switch_episode_while(card_episode, own, cap, part_way, (false, cap))
}

/// [`switch_episode`] while extras can or cannot play: a pick left on
/// an extra that cannot play opens the regular episode after it
/// ([`without_hidden_extra`]), as a Continue card does.
#[must_use]
pub fn switch_episode_while(
    card_episode: f64,
    own: Option<f64>,
    cap: Option<u32>,
    part_way: &[f64],
    (extras_hidden, route_count): (bool, Option<u32>),
) -> Option<f64> {
    let opened = without_hidden_extra(
        resume(own?, cap, part_way),
        cap,
        (extras_hidden, route_count),
    );
    (opened > card_episode).then_some(opened)
}

/// Where a switch to `args.pick` from the card `args.card` opens it.
///
/// # Errors
/// History and cache read errors: a switch that cannot tell where the
/// pick stands does not guess.
pub fn plan(state: &AppState, args: &SwitchArgs) -> Result<SwitchEpisode> {
    let kitsu_id = crate::kitsu_id::require(&args.pick)?;
    let own = crate::commands::history::history_by_kitsu_except(state, kitsu_id, |row| {
        crate::commands::history_link::card_listing(&args.card, row)
    })?;
    let own = own.and_then(|r| row_episode(&r.ep_no));
    Ok(SwitchEpisode {
        episode: switch_episode_while(
            args.episode,
            own,
            args.episode_count,
            &args.part_way,
            (
                crate::commands::availability_extras::source_down(state),
                args.route_count,
            ),
        ),
    })
}

#[cfg(test)]
#[path = "switch_episode_test.rs"]
mod tests;
