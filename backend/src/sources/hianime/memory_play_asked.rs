//! What a play from memory asks of the addresses it tries, and the
//! time it gives each: the entry, audio, quality and deadline; the
//! window every address but the last is asked in; and the addresses an
//! extra is guessed at by its row.

use std::time::Duration;

use tokio::time::Instant;

use super::guess::by_row;
use super::memory::{self, Copy, Listing};
use super::Remembered;
use crate::scraper::embed_hosts::servers::{chain_reserve, ServerCaps};
use crate::scraper::embed_hosts::SERVER_ATTEMPT_BUDGET;

/// What a play from memory asks of the addresses it tries.
#[derive(Clone, Copy)]
pub(super) struct Wanted<'a> {
    /// The Kitsu entry the memory is kept under.
    pub kitsu_id: &'a str,
    /// The audio's mode.
    pub mode: &'a str,
    /// The quality asked.
    pub quality: &'a str,
    /// When the memory's time is up.
    pub by: Instant,
}

/// Where an extra is guessed: the extra, the copy's remembered
/// episodes, and the addresses guessed from them.
pub(super) struct Guesses<'c> {
    /// The extra guessed.
    pub extra: &'c memory::Extra,
    /// The copy's remembered episodes, by label.
    pub episodes: Vec<(String, memory::Episode)>,
    /// The addresses guessed.
    pub urls: Vec<String>,
}

/// The window the address at `i` of `n` is asked in, with `remaining`
/// left of the memory's time: as the native walk windows a show's
/// servers ([`ServerCaps`]), every address but the last has its share
/// of what is left once a whole chain's worth is held back for the
/// last, and the last has all that is left.
pub(super) fn window(caps: &ServerCaps, i: usize, n: usize, remaining: Duration) -> Duration {
    let ahead = n.saturating_sub(1).saturating_sub(i);
    if ahead == 0 {
        return remaining;
    }
    let bound = chain_reserve(SERVER_ATTEMPT_BUDGET);
    if i == 0 {
        caps.first_cap(bound, Some(remaining), ahead)
    } else {
        caps.cap(bound, Some(remaining), ahead)
    }
}

/// The windows for `n` addresses asked within `remaining`
/// ([`window`]).
pub(super) fn windows_for(n: usize, remaining: Duration) -> ServerCaps {
    ServerCaps::for_walk(
        chain_reserve(SERVER_ATTEMPT_BUDGET),
        Some(remaining),
        n.saturating_sub(1),
    )
}

impl Remembered {
    /// The addresses extra `label` of `copy` is guessed at by its row in
    /// the mode `wanted`, with the extra and the copy's remembered
    /// episodes they were guessed from: `None` when it is not guessed.
    pub(super) fn guesses<'c>(
        &self,
        wanted: &Wanted<'_>,
        listing: &Listing,
        copy: &'c Copy,
        label: &str,
    ) -> Option<Guesses<'c>> {
        let extra = copy.extras.iter().find(|extra| extra.label == label)?;
        if !listing.guessed_by_its_row(&copy.key, extra)
            || listing.guesses_gone(&copy.key, label, wanted.mode)
        {
            return None;
        }
        let episodes = memory::episodes(&self.state.cache_pool, wanted.kitsu_id, &copy.key);
        let counts = |row: &memory::Row| listing.counts_by_row(row);
        let urls = by_row(&episodes, wanted.mode, extra.slot, counts);
        (!urls.is_empty()).then_some(Guesses {
            extra,
            episodes,
            urls,
        })
    }

    /// How many of the addresses extra `label` of `copy` is guessed at
    /// ([`Self::guesses`]) a site here reads: those [`Self::tried`]
    /// asks once the episode's own rows are asked. One on a host no
    /// site reads is passed over, and is held no time.
    pub(super) fn guesses_asked(
        &self,
        wanted: &Wanted<'_>,
        listing: &Listing,
        copy: &Copy,
        label: &str,
    ) -> usize {
        self.guesses(wanted, listing, copy, label)
            .map_or(0, |guesses| {
                guesses
                    .urls
                    .iter()
                    .filter(|url| {
                        crate::sources::registry::memory::pages_at(&self.state, url).is_some()
                    })
                    .count()
            })
    }
}
