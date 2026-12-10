//! How a remembered episode is fetched: its own rows first, then an
//! extra's address guessed by its row, forgetting what answers gone.
//! Every address but the last is asked in a window of its own, so one
//! that never answers leaves the rest their time.

use std::time::Duration;

use tokio::time::Instant;

use super::guess::{by_row, guessable_elsewhere};
use super::memory::{self, Copy, Listing};
use super::{Remembered, SERVED_KEPT};
use crate::error::AniError;
use crate::scraper::direct::{Stage, Staged};
use crate::scraper::embed_hosts::servers::{chain_reserve, ServerCaps};
use crate::scraper::embed_hosts::SERVER_ATTEMPT_BUDGET;
use crate::scraper::provider::ResolvedStream;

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
    /// The first of `urls` that plays at `quality` by `by`, with every
    /// one asked before it that answered gone. An address no site here
    /// reads is passed over; one cut off at its window ([`window`]) is
    /// stepped over like one that failed, and kept.
    pub(super) async fn tried(
        &self,
        urls: &[String],
        quality: &str,
        by: Instant,
    ) -> (Option<ResolvedStream>, Vec<String>) {
        let mut gone = Vec::new();
        // Asked as hianime's own play asks the pages its rows name.
        let listed_by = crate::scraper::hianime::page_referer(
            self.state
                .providers
                .origin(crate::scraper::provider::ProviderId::Hianime),
        );
        let read: Vec<_> = urls
            .iter()
            .filter_map(|url| {
                crate::sources::registry::memory::pages_at(&self.state, url).map(|p| (url, p))
            })
            .collect();
        let left = || by.saturating_duration_since(Instant::now());
        let caps = windows_for(read.len(), left());
        for (i, (url, pages)) in read.iter().enumerate() {
            let within = window(&caps, i, read.len(), left());
            let answer = tokio::time::timeout(within, pages.resolve_at(url, quality, &listed_by))
                .await
                .unwrap_or(Err(Staged {
                    stage: Stage::Page,
                    error: AniError::Timeout,
                }));
            match answer {
                Ok(Some(stream)) => {
                    let mut served = self.served.lock().unwrap_or_else(|e| e.into_inner());
                    served.push_front((stream.url.clone(), (*url).clone()));
                    served.truncate(SERVED_KEPT);
                    return (Some(stream), gone);
                }
                Ok(None) => gone.push((*url).clone()),
                Err(failed) => {
                    tracing::debug!(error = ?failed.error, "hianime memory: an address did not play");
                }
            }
        }
        (None, gone)
    }

    /// Episode `label` of `copy`, from its own remembered rows in
    /// the mode `wanted`.
    pub(super) async fn own_rows(
        &self,
        wanted: &Wanted<'_>,
        copy: &Copy,
        label: &str,
    ) -> Option<ResolvedStream> {
        let Wanted {
            kitsu_id,
            mode,
            quality,
            by,
        } = *wanted;
        let pool = &self.state.cache_pool;
        let kept = memory::current_episode(pool, kitsu_id, copy, label)?;
        let urls: Vec<String> = kept
            .rows
            .iter()
            .filter(|row| row.mode == mode)
            .map(|row| row.embed_url.clone())
            .collect();
        let (served, gone) = self.tried(&urls, quality, by).await;
        memory::forget_rows(pool, kitsu_id, &copy.key, label, &gone);
        served
    }

    /// Extra `label` of `copy`, at the numbered address by its row.
    pub(super) async fn guessed(
        &self,
        wanted: &Wanted<'_>,
        listing: &Listing,
        copy: &Copy,
        label: &str,
    ) -> Option<ResolvedStream> {
        let Wanted {
            kitsu_id,
            mode,
            quality,
            by,
        } = *wanted;
        let extra = copy.extras.iter().find(|extra| extra.label == label)?;
        if !listing.guessed_by_its_row(&copy.key, extra)
            || listing.guesses_gone(&copy.key, label, mode)
        {
            return None;
        }
        let pool = &self.state.cache_pool;
        let episodes = memory::episodes(pool, kitsu_id, &copy.key);
        let counts = |row: &memory::Row| listing.counts_by_row(row);
        let urls = by_row(&episodes, mode, extra.slot, counts);
        if urls.is_empty() {
            return None;
        }
        let (served, gone) = self.tried(&urls, quality, by).await;
        if served.is_none() && gone.len() == urls.len() {
            // Gone at every guess: with rows of its own that play, or a
            // guess still to ask in another audio, the extra stays for
            // them and is not guessed in this audio again; with neither,
            // it is no longer where its row was.
            let readers = self.readers();
            let own_rows = memory::current_episode(pool, kitsu_id, copy, label)
                .is_some_and(|kept| kept.rows.iter().any(|row| readers.read(&row.embed_url)));
            let elsewhere = guessable_elsewhere(
                &episodes,
                mode,
                extra.slot,
                |other| listing.guesses_gone(&copy.key, label, other),
                |url| readers.read(url),
                counts,
            );
            if own_rows || elsewhere {
                memory::forget_guesses(pool, kitsu_id, &copy.key, extra, mode);
            } else {
                memory::forget_extra(pool, kitsu_id, &copy.key, extra);
            }
        }
        served
    }
}
