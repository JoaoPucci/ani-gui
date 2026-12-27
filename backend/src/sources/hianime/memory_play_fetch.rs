//! How a remembered episode is fetched: its own rows first, then an
//! extra's address guessed by its row, forgetting what answers gone.
//! Every address but the last is asked in a window of its own, so one
//! that never answers leaves the rest their time.

use tokio::time::Instant;

pub(super) use super::asked::{window, windows_for};
use super::asked::{Guesses, Wanted};
use super::guess::guessable_elsewhere;
use super::memory::{self, Copy, Listing};
use super::{Remembered, SERVED_KEPT};
use crate::error::AniError;
use crate::scraper::direct::{Stage, Staged};
use crate::scraper::provider::ResolvedStream;

impl Remembered {
    /// The first of `urls` that plays at `quality` by `by`, with every
    /// one asked before it that answered gone. An address no site here
    /// reads is passed over; one cut off at its window ([`window`]) is
    /// stepped over like one that failed, and kept. `after` more
    /// addresses may be asked once these are, and are windowed for
    /// alike: the last of `urls` is then not the last address. The
    /// stream is named for the server `server_of` says its address was
    /// listed under. A stream `wanted` turns down is passed by, as
    /// neither gone nor kept.
    pub(super) async fn tried(
        &self,
        urls: &[String],
        quality: &str,
        (by, after): (Instant, usize),
        server_of: &(dyn Fn(&str) -> Option<String> + Sync),
        wanted: &(dyn Fn(&ResolvedStream) -> bool + Sync),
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
        let n = read.len() + after;
        let caps = windows_for(n, left());
        for (i, (url, pages)) in read.iter().enumerate() {
            let within = window(&caps, i, n, left());
            let answer = tokio::time::timeout(within, pages.resolve_at(url, quality, &listed_by))
                .await
                .unwrap_or(Err(Staged {
                    stage: Stage::Page,
                    error: AniError::Timeout,
                }));
            match answer {
                Ok(Some(stream)) if !wanted(&stream) => {}
                Ok(Some(mut stream)) => {
                    stream.read_from.server = server_of(url);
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
    /// the mode `wanted`, holding back time for `after` addresses to
    /// ask once they are ([`Self::tried`]).
    pub(super) async fn own_rows(
        &self,
        wanted: &Wanted<'_>,
        copy: &Copy,
        label: &str,
        after: usize,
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
        // Each address is the server its row was listed under.
        let server_of = |url: &str| {
            kept.rows
                .iter()
                .find(|row| row.mode == mode && row.embed_url == url)
                .map(|row| row.name.clone())
        };
        let (served, gone) = self
            .tried(&urls, quality, (by, after), &server_of, &|_| true)
            .await;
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
        let Guesses {
            extra,
            episodes,
            urls,
        } = self.guesses(wanted, listing, copy, label)?;
        let pool = &self.state.cache_pool;
        let counts = |row: &memory::Row| listing.counts_by_row(row);
        // An address guessed by its row was listed under no server.
        let (served, gone) = self
            .tried(&urls, quality, (by, 0), &|_| None, &|_| true)
            .await;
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
