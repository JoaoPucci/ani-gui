//! The answer to "what of this show can be played, and how far", put
//! together from the sources.
//!
//! [`offer`] reads what the catalogue knows of the show, asks each
//! source that is switched on what it holds, and hands what they said
//! to [`super::merge::merge`]. It decides only who is asked, and how:
//!
//! - **Kept facts first.** The batch read ([`kept_verdicts`]) asks
//!   no site and reads the catalogue only as far as it is kept: every
//!   source answers from what it has kept. A check nobody waits on (a
//!   card's, in the background) asks the sources in turn first
//!   ([`super::card::check`]), at their pace for cards, and its answer
//!   is then read the same way and told the card's verdict. A check a viewer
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

use super::card::{self, Said, Verdict};
use super::merge::{self, Asked, ShowOffer};
use super::standing::{self, Seated};
use super::SourcesOn;
use crate::app::AppState;
use crate::commands::availability::{AvailabilityBatchArgs, AvailabilityBatchResponse};
use crate::foundation::{placing, Ask, Show};
use crate::offer::merge::Standing;
use crate::sources::{Audio, Ceiling, Cx, RequestClass, SiteAccess};

#[path = "answer_behind.rs"]
mod behind;
#[path = "answer_order.rs"]
mod order;
#[path = "answer_question.rs"]
mod question;
#[path = "answer_reading.rs"]
mod reading;

use question::show_asked;
pub use question::Question;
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
    let mut offer = merge::merge(
        &Asked {
            ceiling: show.ceiling,
        },
        &views,
    );
    // The files the switched-on sources keep as holding several
    // episodes: what a play found, whatever each source's standing now.
    offer.joined = super::joined::together(seated.iter().flat_map(|seat| {
        let scope = crate::sources::facts::ShowScope::new(
            seat.source.descriptor().id,
            &show.query.kitsu_id,
            audio,
        );
        crate::sources::joins::kept(&state.cache_pool, &scope)
    }))
    .iter()
    .map(super::joined::Joined::from)
    .collect();
    let offer = merge::remarked(offer);
    // A source that cannot be asked now, or was asked and did not
    // answer, may still play some of what it holds from what it
    // remembers; that much stays offered.
    let kept: Vec<_> = seated
        .iter()
        .filter(|seat| reading.addresses(seat))
        .zip(&views)
        .filter(|(_, view)| view.standing != Standing::Usable)
        .map(|(seat, _)| seat.source.kept_playable(&show.query, audio))
        .collect();
    merge::with_kept(offer, &kept)
}

/// The check's answer in the video sources' mode: what of the show
/// `asked` names can be played, and how far, from every source that
/// is switched on. A reading left running behind the answer notes
/// its ticket on the read being served.
pub async fn offer(state: &Arc<AppState>, on: SourcesOn, asked: &Question) -> ShowOffer {
    // A card's check asks the sources in turn first, and its answer is
    // then read from what they kept, told the card's verdict.
    let verdict = if asked.class() == RequestClass::CardCheck {
        Some(card::check(state, on, &asked.released).await)
    } else {
        None
    };
    let seated = standing::seated(state, on);
    let show = show_asked(state, on, asked).await;
    let offer = answer(state, asked, &show, &seated).await;
    match verdict {
        Some(verdict) => card::told(offer, verdict),
        None => offer,
    }
}

/// The batch read's answer in the video sources' mode, from what the
/// sources have kept: no site is asked, and neither is the
/// catalogue. A show is listed only when what is kept is a verdict,
/// and counted only when it can be played and a count is kept.
///
/// A source asked by tracker number keeps its facts by the number the
/// catalogue gives the show and the show's filing on that entry, which
/// the batch reads as the app has kept them
/// ([`crate::foundation::placing::kept`]). Each source is read for its
/// kept "carried" fact as a card's check reads it, and the show is
/// listed on the card's verdict ([`super::card::verdict`]): playable
/// when one source kept it as carried and can be asked, not playable
/// only when every source that can address the show kept that it is
/// not, and not listed otherwise. Where the show's number or filing
/// is not kept, a source asked by number has not answered, so the show
/// is not listed as unplayable on the word of the others alone; a show
/// kept as having no number is one such a source cannot address.
/// The show's count and status are Kitsu's entry's as it is kept (the
/// show page's row, else the catalogue's own copy); where
/// either is missing, a yes is listed only when it would be one with
/// the missing one read as one episode, or as finished, too
/// ([`kept_verdict`]).
pub async fn kept_verdicts(
    state: &Arc<AppState>,
    on: SourcesOn,
    args: &AvailabilityBatchArgs,
) -> AvailabilityBatchResponse {
    let seated = standing::seated_for_cards(state, on);
    kept_verdicts_of(state, on, args, &seated).await
}

/// [`kept_verdicts`] of the sources `seated`.
pub(crate) async fn kept_verdicts_of(
    state: &Arc<AppState>,
    on: SourcesOn,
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
        let show = placing::kept(
            state,
            on,
            &Ask {
                kitsu_id: id,
                title: "",
                aliases: &[],
                episode: None,
            },
        );
        match kept_verdict(&state.cache_pool, &show, audio, seated).await {
            Verdict::NotKnown | Verdict::Unreached => {}
            Verdict::No => {
                answer.cached.insert(id.clone(), false);
            }
            Verdict::Yes => {
                answer.cached.insert(id.clone(), true);
                if let Some(count) = kept_count(state, &show, audio, seated).await {
                    answer.playable_episode_counts.insert(id.clone(), count);
                }
            }
        }
    }
    answer
}

/// How far `show` can be played in `audio`, from what the sources
/// `seated` have kept, with no site asked. `None` when none kept it.
async fn kept_count(
    state: &Arc<AppState>,
    show: &Show,
    audio: Audio,
    seated: &[Seated],
) -> Option<u32> {
    let reading = Reading {
        state,
        show,
        audio,
        class: RequestClass::CardCheck,
    };
    let views = reading.kept(seated).await;
    // A show placed from what is kept: no ceiling is read for it.
    let uncounted = Asked {
        ceiling: Ceiling::Unknown,
    };
    merge::merge(&uncounted, &views)
        .as_other()
        .and_then(|kept| kept.count)
}

/// The verdict on `show` in `audio` from what the sources `seated`
/// have kept, with no site asked, a yes from a source left with
/// nothing to play by what plays found missing read as a no, as a
/// card's check reads it ([`crate::offer::noted::told`]).
///
/// A show placed with no count or no status (Kitsu's entry not kept,
/// or kept without them) lacks what a card's check is handed by the
/// page, and the rules a verdict is read under read both. A yes is
/// kept as the verdict only when the show, with what is missing read as
/// those rules bite hardest on it (one episode, finished), would be a
/// yes too; otherwise nothing kept says which it is, and the card's
/// check is left to say.
async fn kept_verdict(
    pool: &crate::cache::SqlitePool,
    show: &Show,
    audio: Audio,
    seated: &[Seated],
) -> Verdict {
    let query = &show.query;
    let verdict = kept_verdict_as(pool, query, audio, seated).await;
    if verdict != Verdict::Yes || (query.status.is_some() && query.episode_count.is_some()) {
        return verdict;
    }
    let strictest = crate::sources::ShowQuery {
        episode_count: query.episode_count.or(Some(1)),
        status: query
            .status
            .clone()
            .or_else(|| Some("finished".to_string())),
        ..query.clone()
    };
    match kept_verdict_as(pool, &strictest, audio, seated).await {
        Verdict::Yes => Verdict::Yes,
        Verdict::No | Verdict::NotKnown | Verdict::Unreached => Verdict::NotKnown,
    }
}

/// [`kept_verdict`] of the show `query`, read as it was placed.
async fn kept_verdict_as(
    pool: &crate::cache::SqlitePool,
    query: &crate::sources::ShowQuery,
    audio: Audio,
    seated: &[Seated],
) -> Verdict {
    let cx = Cx {
        class: RequestClass::CardCheck,
        site: SiteAccess::Closed,
    };
    let mut said = Vec::new();
    let mut denied = super::card::Denied::default();
    for seat in seated
        .iter()
        .filter(|seat| seat.source.descriptor().addressing.addresses(query))
    {
        let answer = seat.source.carries(&cx, query, audio).await;
        let one = Said::of(&answer, seat.standing == Standing::Usable);
        let one = crate::offer::noted::told(pool, seat, query, audio, one).await;
        said.push(denied.told(pool, &cx, seat, (query, audio), one).await);
    }
    card::verdict(&said)
}

#[cfg(test)]
#[path = "answer_test.rs"]
pub(crate) mod tests;

#[cfg(test)]
#[path = "answer_kept_test.rs"]
mod kept_tests;

#[cfg(test)]
#[path = "answer_noted_test.rs"]
mod noted_tests;

#[cfg(test)]
#[path = "answer_embeds_test.rs"]
mod embeds_tests;
