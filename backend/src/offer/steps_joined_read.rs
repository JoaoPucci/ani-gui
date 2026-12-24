//! What the steps route reads in the video sources' mode: the files
//! the switched-on sources keep as joined, and the notes that make a
//! plain hole ([`super`]), and the step on a hole stops
//! ([`stopped_at_hole`]). Split from the pure steps so each file stays
//! inside the complexity ratchet's per-file bar.

use std::sync::Arc;

use super::super::steps::steps;
use super::super::Mode;
use super::{
    steps_across, together, whole, Join, ShowAnswers, ShowAsk, ShowAsks, ShowSteps,
    HOLE_RECHECK_SECS,
};
use crate::app::AppState;
use crate::cache::as_of::Reading;
use crate::sources::facts::ShowScope;
use crate::sources::{joins, Audio};

/// The audio `asked` plays in.
fn audio_of(asked: &ShowAsk) -> Audio {
    Audio::for_mode(asked.mode.as_deref().unwrap_or_default())
        .filter(|audio| *audio == Audio::Dub)
        .unwrap_or(Audio::Sub)
}

/// Whether every switched-on source still has nothing for `episode`
/// of the show `asked` names, in its audio, as each noted it: a plain
/// hole. Not one when a source was never asked, or none is on, or the
/// page plays a copy other than the numbered one
/// ([`ShowAsk::kept_show`]), or the show is not known to have finished
/// ([`crate::sources::notes::holds_kept`]): a site can list an episode
/// just aired before its stream works.
fn hole(
    (state, reading): (&Arc<AppState>, &Reading<'_>),
    seated: &[super::super::standing::Seated],
    asked: &ShowAsk,
    episode: u32,
) -> bool {
    let Some(kitsu) = asked.kept_show() else {
        return false;
    };
    let now = crate::sources::facts::now();
    !seated.is_empty()
        && crate::sources::notes::holds_kept_in(reading, kitsu, None)
        && seated.iter().all(|seat| {
            let scope = ShowScope::new(seat.source.descriptor().id, kitsu, audio_of(asked));
            crate::sources::notes::not_there_anywhere(&state.cache_pool, &scope, episode, now)
        })
}

/// The joined files the switched-on sources keep for the show `asked`
/// names, in the audio it names. None for an ask naming no show, or a
/// copy other than the numbered one ([`ShowAsk::kept_show`]).
#[must_use]
pub fn kept_for(
    state: &Arc<AppState>,
    seated: &[super::super::standing::Seated],
    asked: &ShowAsk,
) -> Vec<Join> {
    let Some(kitsu) = asked.kept_show() else {
        return Vec::new();
    };
    let audio = audio_of(asked);
    together(seated.iter().flat_map(|seat| {
        let scope = ShowScope::new(seat.source.descriptor().id, kitsu, audio);
        joins::kept(&state.cache_pool, &scope)
    }))
}

/// The joined files a step reads for the show `asked` names: the kept
/// ones ([`kept_for`]) but a file holding a later episode a
/// switched-on source is known to hold on its own
/// ([`alone::alone_for`], [`super::super::joined::standing`]).
#[must_use]
pub fn stepped(
    (state, reading): (&Arc<AppState>, &Reading<'_>),
    seated: &[super::super::standing::Seated],
    asked: &ShowAsk,
) -> Vec<Join> {
    let kept = kept_for(state, seated, asked);
    let alone = alone::alone_for((state, reading), seated, asked, &kept);
    super::super::joined::standing(&kept, &alone)
}

#[path = "steps_joined_alone.rs"]
mod alone;
pub use alone::alone_for;

/// The answer to `asks` in the launch's mode: across the joins kept in
/// the video sources' mode, and [`steps`]'s alone otherwise, reading
/// nothing.
pub async fn answers(state: &Arc<AppState>, asks: &ShowAsks) -> ShowAnswers {
    let seated = match super::super::mode::of(state).await {
        Mode::Sources(on) => Some(super::super::standing::seated(state, on)),
        Mode::Legacy => None,
    };
    ShowAnswers {
        steps: asks
            .asks
            .iter()
            .map(|asked| match &seated {
                Some(seated) => lapsing(state, seated, asked),
                None => ShowSteps {
                    steps: steps(&asked.ask),
                    resume_at: None,
                    recheck_in: None,
                },
            })
            .collect(),
    }
}

/// The answer to `asked` in the video sources' mode, as what the
/// route reads stands at `reading`'s moment.
fn answer_at(
    state: &Arc<AppState>,
    seated: &[super::super::standing::Seated],
    asked: &ShowAsk,
    reading: &Reading<'_>,
) -> ShowSteps {
    stopped_at_hole(
        steps_across(asked, &stepped((state, reading), seated, asked)),
        |episode| hole((state, reading), seated, asked, episode),
    )
}

/// The answer to `asked` in the video sources' mode, held only until
/// something it read lapses where that changes it
/// ([`crate::cache::as_of`]): a kept row's lifetime running out is not
/// counted as a change of what the route reads
/// ([`crate::sources::kept_revision`]), so the answer says when.
fn lapsing(
    state: &Arc<AppState>,
    seated: &[super::super::standing::Seated],
    asked: &ShowAsk,
) -> ShowSteps {
    let now = Reading::now(&state.cache_pool);
    let answer = answer_at(state, seated, asked, &now);
    let said = |answer: &ShowSteps| (answer.steps, answer.resume_at);
    let changes = crate::cache::as_of::first_change(&now, &said(&answer), |later| {
        said(&answer_at(state, seated, asked, later))
    });
    held_until(answer, changes.map(|at| at - now.moment()))
}

/// `answer`, held no longer than `lapse` seconds, when that is sooner
/// than it says.
#[must_use]
pub fn held_until(mut answer: ShowSteps, lapse: Option<u64>) -> ShowSteps {
    let lapse = lapse.map(|secs| u32::try_from(secs).unwrap_or(u32::MAX));
    answer.recheck_in = match (answer.recheck_in, lapse) {
        (Some(said), Some(lapse)) => Some(said.min(lapse)),
        (said, lapse) => said.or(lapse),
    };
    answer
}

/// `answer` with Next and auto-play stopped at a plain hole: the step
/// on is closed when it is a whole episode `hole` says nobody has, and
/// the answer then holds for [`HOLE_RECHECK_SECS`]. Only the step on
/// stops; nothing is skipped.
#[must_use]
pub fn stopped_at_hole(mut answer: ShowSteps, hole: impl Fn(u32) -> bool) -> ShowSteps {
    if let Some(around) = answer.steps.around.as_mut() {
        if around.next.open && whole(Some(around.next.episode)).is_some_and(hole) {
            around.next.open = false;
            answer.recheck_in = Some(HOLE_RECHECK_SECS);
        }
    }
    answer
}
