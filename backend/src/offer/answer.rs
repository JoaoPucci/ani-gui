//! The answer to "what of this show can be played, and how far", put
//! together from the sources.
//!
//! [`offer`] reads what the catalogue knows of the show, asks each
//! source that is switched on what it holds, and hands what they said
//! to [`super::merge::merge`]. It decides only who is asked, and how:
//!
//! - **Kept facts first.** A check nobody waits on (a card's, in the
//!   background) and the batch read ([`kept_verdicts`]) ask no site
//!   and read no catalogue: every source answers from what it has
//!   kept. A check a viewer
//!   waits on asks a site only where what is kept does not settle the
//!   question. A viewer's ask to check again is the exception: what
//!   is kept is the claim being questioned, and every source that can
//!   be asked is, before the answer goes out. A source that cannot be
//!   asked is read for what it kept all the same, and so is one whose
//!   site fails the ask, once it has: what it kept is withheld, never
//!   offered, and its silence is no verdict.
//! - **Lazily across the sources asked by number.** They are asked in
//!   their order, and one is asked only while those before it do not
//!   reach as far as the catalogue says the show goes, or cannot be
//!   asked. The count offered is the largest among them all the same,
//!   since every source's kept facts are read.
//! - **A source with a list of its own is slower**, and is not waited
//!   for when something can already be played: the answer goes out
//!   marked `pending`, carrying a ticket, and the page reads once
//!   more when the reading lands. When nothing can be played yet the
//!   reading is waited for, as the released check waits for it, and
//!   so it is on a viewer's ask to check again.
//!
//! A source that cannot be asked is still read for what it has kept:
//! what it holds exists, and is withheld.

use std::sync::Arc;

use super::merge::{self, Asked, Place, ShowOffer};
use super::standing::{self, Seated};
use super::SourcesOn;
use crate::app::AppState;
use crate::commands::availability::{AvailabilityBatchArgs, AvailabilityBatchResponse};
use crate::foundation::{Ask, Show};
use crate::sources::{Audio, Ceiling, RequestClass};

#[path = "answer_order.rs"]
mod order;
#[path = "answer_question.rs"]
mod question;
#[path = "answer_reading.rs"]
mod reading;

use question::{other, show_asked};
pub use question::{Question, Viewer};
use reading::Reading;

/// What of the show `asked` names can be played, and how far, from
/// the sources `seated`.
pub(crate) async fn answer(
    state: &Arc<AppState>,
    asked: &Question,
    show: &Show,
    seated: &[Seated],
) -> ShowOffer {
    let audio = asked.audio();
    let reading = Reading {
        state,
        show,
        audio,
        class: asked.class(),
    };
    let views = reading.asked(seated).await;
    // The other audio is read from what is kept: nobody asked about
    // it, and what is known of it is a hint beside this answer.
    let beside = Reading {
        audio: other(audio),
        class: RequestClass::CardCheck,
        ..reading
    };
    let kept_beside = beside.kept(seated).await;
    let unplaced = Asked {
        place: Place::default(),
        kitsu_count: show.query.episode_count,
        ceiling: show.ceiling,
        other_audio: None,
    };
    let other_audio = merge::merge(&unplaced, &kept_beside).as_other();
    merge::merge(
        &Asked {
            place: asked.place(),
            other_audio,
            ..unplaced
        },
        &views,
    )
}

/// The check's answer in the video sources' mode: what of the show
/// `asked` names can be played, and how far, from every source that
/// is switched on. A reading left running behind the answer notes
/// its ticket on the read being served.
pub async fn offer(state: &Arc<AppState>, on: SourcesOn, asked: &Question) -> ShowOffer {
    let seated = standing::seated(state, on);
    let show = show_asked(state, on, asked).await;
    answer(state, asked, &show, &seated).await
}

/// The batch read's answer in the video sources' mode, from what the
/// sources have kept: no site is asked, and neither is the
/// catalogue. A show is listed only when what is kept is a verdict,
/// and counted only when it can be played and a count is kept.
///
/// A source asked by tracker number is not read here: its facts are
/// kept by the number the catalogue gives the show, and the batch
/// asks the catalogue nothing. It counts as not having answered, so
/// while one is switched on a show is never listed as unplayable on
/// the word of the others alone.
pub async fn kept_verdicts(
    state: &Arc<AppState>,
    on: SourcesOn,
    args: &AvailabilityBatchArgs,
) -> AvailabilityBatchResponse {
    let seated = standing::seated(state, on);
    kept_verdicts_of(state, on, args, &seated).await
}

/// [`kept_verdicts`] of the sources `seated`.
pub(crate) async fn kept_verdicts_of(
    state: &Arc<AppState>,
    _on: SourcesOn,
    args: &AvailabilityBatchArgs,
    seated: &[Seated],
) -> AvailabilityBatchResponse {
    let audio = Audio::for_mode(&args.mode)
        .filter(|audio| *audio == Audio::Dub)
        .unwrap_or(Audio::Sub);
    let mut answer = AvailabilityBatchResponse {
        cached: std::collections::HashMap::new(),
        playable_episode_counts: std::collections::HashMap::new(),
    };
    for id in args.kitsu_ids.iter().filter(|id| !id.is_empty()) {
        let show = Show::unread(&Ask {
            kitsu_id: id,
            title: "",
            aliases: &[],
            episode: None,
        });
        let reading = Reading {
            state,
            show: &show,
            audio,
            class: RequestClass::CardCheck,
        };
        let views = reading.kept(seated).await;
        let unplaced = Asked {
            place: Place::default(),
            kitsu_count: None,
            ceiling: Ceiling::Unknown,
            other_audio: None,
        };
        let Some(kept) = merge::merge(&unplaced, &views).as_other() else {
            continue;
        };
        answer.cached.insert(id.clone(), kept.available);
        if let Some(count) = kept.count {
            answer.playable_episode_counts.insert(id.clone(), count);
        }
    }
    answer
}

#[cfg(test)]
#[path = "answer_test.rs"]
pub(crate) mod tests;
