//! hianime's quiet settle of a guessed (≈) Continue card: the guess
//! that the card's history row was written by the show a play streams
//! stands when the listing hianime picks for that show is the row's
//! own — the same show key, or a retired provider's row naming the
//! same listing ([`crate::scraper::provider::same_listing`]), as the
//! released play settles it.
//!
//! The listing hianime picks is the one it remembers for the show
//! ([`super::memory`]) when it has read it before: that answers at
//! once and asks nothing, and is as current as hianime's last read of
//! the show, which the remembered listing is replaced by. Otherwise a
//! viewer's play starts hianime's check of the show, as a viewer's ask
//! to check again would (kept answers are no answer to it: they teach
//! nothing), behind a ticket the page follows; a warm, which starts no
//! check, follows one already running. The check teaches the memory,
//! which then says. hianime down, though switched on, is asked nothing:
//! what it remembers still settles the guess, as a play is still served
//! from it; else nothing does. Switched off, hianime has no seat in the
//! play ([`crate::offer::standing::seats`]), so its memory is not read,
//! as [`memory::memory_usable`] rules, and nothing settles the guess.

use std::sync::Arc;

use super::memory::{self, Listing};
use crate::app::AppState;
use crate::cache::SqlitePool;
use crate::offer::SourcesOn;
use crate::sources::registry::guess::Settle;
use crate::sources::{Audio, Ceiling, Cx, RequestClass, ShowQuery, SiteAccess, Source, SourceId};

/// Whether `listing`, the listing hianime picked for a show, is the
/// history row `row`'s own: any of its copies is.
#[must_use]
pub fn names_row(listing: &Listing, row: &str) -> bool {
    listing
        .copies
        .iter()
        .any(|copy| crate::scraper::provider::same_listing(row, &copy.key))
}

/// What hianime knows of the guess that the history row `row` was
/// written by the Kitsu entry `kitsu_id`: settled or not when it
/// remembers the listing it picks for the show, nothing otherwise.
#[must_use]
pub fn known(pool: &SqlitePool, kitsu_id: &str, row: &str) -> Option<Settle> {
    memory::listing(pool, kitsu_id).map(|listing| {
        if names_row(&listing, row) {
            Settle::Settled
        } else {
            Settle::Ask
        }
    })
}

/// What hianime says of the guess that `row` was written by `show`,
/// asked in `audio`: nothing settles it while hianime is switched off;
/// what it remembers, if it does; else, while it is down, nothing; else
/// the check of the show already running for it, or when `reads`, the
/// check it starts now ([`read`]). A play that `reads` nothing (a warm)
/// follows a running check, so the session it opens settles with it.
#[must_use]
pub fn settle(
    state: &Arc<AppState>,
    on: SourcesOn,
    row: &str,
    show: &ShowQuery,
    audio: Audio,
    reads: bool,
) -> Settle {
    let Some(seat) = seat(state, on) else {
        return Settle::Ask;
    };
    if let Some(known) = known(&state.cache_pool, &show.kitsu_id, row) {
        return known;
    }
    if !seat.usable {
        return Settle::Ask;
    }
    let name = work_name(row, show, audio);
    if !reads {
        return crate::commands::held_fill::work::joined(state, &name)
            .map_or(Settle::Ask, Settle::Settling);
    }
    read(state, seat.source, &name, row, show, audio)
}

/// What hianime remembers of the guess that `row` was written by the
/// Kitsu entry `kitsu_id`, read with no request: settled when the
/// listing it remembers for the show is the row's own, whether or not
/// it is down; nothing while it is switched off.
#[must_use]
pub fn remembered(state: &Arc<AppState>, on: SourcesOn, row: &str, kitsu_id: &str) -> Settle {
    seat(state, on)
        .and_then(|_| known(&state.cache_pool, kitsu_id, row))
        .unwrap_or(Settle::Ask)
}

/// hianime's seat in a play, while it is switched on.
fn seat(state: &Arc<AppState>, on: SourcesOn) -> Option<crate::offer::run::Seat> {
    crate::offer::standing::seats(state, on)
        .into_iter()
        .find(|seat| seat.source.descriptor().id == SourceId::Hianime)
}

/// The name a check of `show` in `audio` for the row `row` runs under.
fn work_name(row: &str, show: &ShowQuery, audio: Audio) -> String {
    format!("guess\u{0}{}\u{0}{row}\u{0}{}", show.kitsu_id, audio.mode())
}

/// Start hianime's check of `show` in `audio` behind a ticket, or join
/// the one already running: the ticket lands when the listing it picks
/// is `row`'s own. Nothing settles it when no ticket can be had.
fn read(
    state: &Arc<AppState>,
    source: Arc<dyn Source>,
    name: &str,
    row: &str,
    show: &ShowQuery,
    audio: Audio,
) -> Settle {
    let Some(held) = crate::commands::held_fill::work::hold(state, name) else {
        return Settle::Ask;
    };
    if let Some(running) = held.started {
        let (state, row, show) = (Arc::clone(state), row.to_string(), show.clone());
        tokio::spawn(async move {
            let cx = Cx {
                class: RequestClass::QuietRecheck,
                site: SiteAccess::Open,
            };
            // What it says is kept as the check keeps it; the listing
            // it picked is taught to the memory, read next.
            let _ = source.survey(&cx, &show, audio, Ceiling::Unknown).await;
            if known(&state.cache_pool, &show.kitsu_id, &row) == Some(Settle::Settled) {
                running.landed();
            }
        });
    }
    Settle::Settling(held.ticket)
}

#[cfg(test)]
#[path = "guess_settle_test.rs"]
mod tests;
