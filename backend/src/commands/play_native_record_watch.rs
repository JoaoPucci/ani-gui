//! Recording a watch on the history: the row, its stamp and, when the
//! caller knows the Kitsu id, the id on the row and the show's reverse
//! mapping — what mark-watched and a handoff's started program both
//! write ([`super`]).

use crate::app::AppState;
use crate::history::guard::{Asked, WatchAsked};

use super::{
    add_accepted_id, judged_by_cache, recorded_id, settle_refused_id, stamp_watched_at, Watch,
};

/// Record a watch: the history row, the watched-at stamp and, when
/// the caller knows the Kitsu id, the id on the row and the show's
/// reverse mapping. A handoff records once its player has started —
/// the spawn is the watch, and a player that failed to start leaves
/// nothing behind; the embedded player records on mark-watched, which
/// the renderer sends once its player opened on the play. The mapping
/// is what lets the row be found by the Kitsu id, and what puts its
/// stamp in the running when two providers have each left a row. A
/// watch without a show id goes onto the row of the card that asked
/// for it, as the history holds it then ([`on_card_row`]); with no
/// card, or the card's row gone, it records nothing.
///
/// The row leads and the rest follow: a history write that fails —
/// the state directory unwritable or full while the cache is not —
/// ends the recording, logged and kept for the renderer to try again
/// (below), with nothing else written, since a stamp advanced for a
/// watch that never reached the file would make that row the show's
/// latest and hand the resume its stale episode over another
/// provider's real one. The row and then the stamp go down before
/// anything waits on Kitsu.
///
/// The row carries the given Kitsu id only once the cour guard accepts
/// it: in the same write when the cached detail already answers the
/// guard, otherwise after the guard's one Kitsu read, whose verdict
/// settles both the mapping and the row's id ([`settle_refused_id`],
/// [`add_accepted_id`]).
///
/// The frontend does not wait for a recording, so the show can be
/// removed from history while the guard is still reading Kitsu. What
/// the recording writes after that read — the mapping, the id on the
/// row — it writes only if the show was not removed since the row went
/// down ([`crate::history::guard`]): a removal wins over a watch begun
/// before it.
///
/// `asked` is when the viewer asked for the watch: the guard's moment
/// its request began, and the wall clock's, which the row and the
/// watched-at stamp record. A handoff is asked for before its stream
/// resolves, and the show can be removed from history while it
/// resolves, under the key the resolve lands on or another: the player
/// still opens, and the watch is not recorded — the removal stands, as
/// it does over everything else a play begun before it would write. A
/// watch of the show asked for after this one stands over it too,
/// whenever it reached the history: its row and stamp stay, and this
/// watch writes nothing. One asked for before it does not, even landing
/// while the stream resolves: it is the older watch
/// ([`crate::history::guard::Held::stood_over`]). Stood over is not a
/// failure — the show's latest watch is on the row — so nothing is
/// kept to try again, and the answer is `None`, as for a watch
/// recorded.
///
/// `card` is the Continue card whose play this is
/// ([`crate::commands::play::PlayArgs::card`]), or none: the note of
/// which card the row came from ([`crate::commands::guessed_from`]) is
/// settled with the watch.
///
/// A watch the history refused is kept for the renderer to try again
/// ([`crate::commands::unsaved_watch`]): the answer is the token it is
/// sent back under, `None` once the watch is on the history or nothing
/// needs to be.
pub(crate) async fn record_watch_requested_at(
    state: &AppState,
    watch: &Watch,
    kitsu_id: Option<&str>,
    asked: WatchAsked,
    card: Option<&str>,
) -> Option<String> {
    // A handoff's player has started: the route cannot answer that the
    // handoff failed, so it hands the renderer the watch to try again.
    try_record_watch_requested_at(state, watch, kitsu_id, asked, card)
        .await
        .err()
        .map(|_logged| {
            crate::commands::unsaved_watch::keep(
                &state.history_path,
                crate::commands::unsaved_watch::Unsaved {
                    watch: watch.clone(),
                    kitsu_id: kitsu_id.map(str::to_owned),
                    card: card.map(str::to_owned),
                    asked,
                },
            )
        })
}

/// [`record_watch_requested_at`], saying whether the watch reached the
/// history: `Ok` once its row is written — or once nothing needs to be,
/// the show removed since the watch was `asked` for, or its row
/// carrying a watch asked for after it, which stands over it — and the
/// history's error, logged, when the row could not be written.
/// Mark-watched answers with it, so the renderer can tell a lost watch
/// from a recorded one. What follows the row (the mapping, the row's
/// Kitsu id) is no part of the answer: the watch is on the history.
///
/// # Errors
/// The history's read or write failing: the file, or the drive it is
/// on, out of reach, or a write refused.
pub(crate) async fn try_record_watch_requested_at(
    state: &AppState,
    watch: &Watch,
    kitsu_id: Option<&str>,
    asked: WatchAsked,
    card: Option<&str>,
) -> crate::error::Result<()> {
    let found;
    let watch = if watch.show_id.is_empty() {
        let Some(on_row) = on_card_row(state, watch, card)? else {
            return Ok(());
        };
        found = on_row;
        &found
    } else {
        watch
    };
    // A row keyed by its Kitsu entry is that entry's: nothing to guard
    // or map ([`crate::commands::play_sources_record`]).
    if crate::history::neutral::kitsu_of(&watch.show_id).is_some() {
        return crate::commands::play_sources_record::record_watch(state, watch, asked, card);
    }
    // Only a Kitsu id is one: anything else the page sent is no id, and
    // reaches neither the row nor the mapping and its played mark.
    let given = kitsu_id.and_then(crate::history::kitsu_id_in);
    let judged = judged_by_cache(state, &watch.title, given);
    // The watch's moment travels with the row, in the same write, so
    // the recency the resume and the strip rank by is not left to a
    // store the row was not written to; the cache's copy follows.
    let mut entry = crate::history::HistoryEntry {
        ep_no: watch.ep_no.clone(),
        id: watch.show_id.clone(),
        title: watch.title.clone(),
        watched_at: Some(asked.at_ms),
        kitsu_id: judged.clone(),
        own_number: true,
    };
    // The row, its stamp and the moment the recording begins are one
    // step with the history held: a removal runs wholly before it —
    // and the watch is new, unless its request began before that
    // removal, when nothing is recorded — or wholly after it, and
    // takes the row and the stamp together. A watch of the show asked
    // for after this one keeps the row too, whenever it got here.
    let since = Asked {
        begun: asked.begun,
        page: given,
    };
    let recorded = crate::history::guard::hold(&state.history_path, |held| {
        if held.stood_over(since, asked.at_ms, &watch.show_id)? {
            return Ok(None);
        }
        // The id the row held is read in the same hold as the write:
        // a read that fails fails the write, and is never taken for a
        // row without one.
        let previous = recorded_id(held, &watch.show_id)?;
        // A link the viewer saved since the request began names the
        // row's show: the watch records its episode and moment, and
        // leaves the row's id, and the mapping, as the link left them.
        let linked = held.linked_since(asked.begun, &watch.show_id);
        if linked {
            entry.kitsu_id.clone_from(&previous);
        }
        held.upsert(entry)?;
        // The row records the page only once the guard accepts it; a
        // removal before then still has to know it.
        held.played_from(&watch.show_id, given);
        stamp_watched_at(state, &watch.show_id, asked.at_ms);
        // The card note goes with the row it is about: a watch the
        // guard turned away settles none.
        crate::commands::guessed_from::record(state, card, &watch.show_id);
        Ok::<_, crate::error::AniError>(Some((held.epoch(), previous, linked)))
    });
    let (begun, previous, linked) = match recorded {
        Ok(Some(recorded)) => recorded,
        Ok(None) => return Ok(()),
        Err(e) => {
            tracing::warn!(
                show_id = %watch.show_id,
                error = ?e,
                "history write failed; the watch is not recorded",
            );
            return Err(e);
        }
    };
    let Some(kid) = given.filter(|_| !linked) else {
        return Ok(());
    };
    let accepted = crate::commands::kitsu::try_put_allmanga_kitsu_mapping(
        state,
        &watch.show_id,
        &watch.title,
        kid,
        begun,
    )
    .await;
    if !accepted {
        settle_refused_id(state, watch, kid, previous, begun).await;
    } else if judged.is_none() {
        add_accepted_id(state, watch, kid, begun);
    }
    Ok(())
}

/// A watch naming no show — a guessed card's play whose card row was
/// not in the history as it resolved, removed or unreadable then
/// ([`crate::commands::play_sources_guess::Guess::watch`]) — put on the card's
/// row as the history holds it now. `None` for a play no card asked, or
/// a card row that is gone: the viewer removed it, and nothing is
/// recorded.
///
/// # Errors
/// The history cannot be read.
fn on_card_row(
    state: &AppState,
    watch: &Watch,
    card: Option<&str>,
) -> crate::error::Result<Option<Watch>> {
    let Some(card) = card else {
        return Ok(None);
    };
    let rows = crate::history::read_all(&state.history_path).inspect_err(|e| {
        tracing::warn!(error = ?e, "history read failed; the card's watch is not recorded");
    })?;
    Ok(rows.into_iter().find(|r| r.id == card).map(|row| Watch {
        show_id: row.id,
        title: row.title,
        ep_no: watch.ep_no.clone(),
    }))
}
