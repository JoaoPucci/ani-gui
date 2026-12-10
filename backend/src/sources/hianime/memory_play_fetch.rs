//! How a remembered episode is fetched: its own rows first, then an
//! extra's address guessed by its row, forgetting what answers gone.

use super::guess::{by_row, guessable_elsewhere};
use super::memory::{self, Copy, Listing};
use super::{Remembered, SERVED_KEPT};
use crate::scraper::provider::ResolvedStream;

impl Remembered {
    /// The first of `urls` that plays at `quality`, with every one
    /// asked before it that answered gone.
    pub(super) async fn tried(
        &self,
        urls: &[String],
        quality: &str,
    ) -> (Option<ResolvedStream>, Vec<String>) {
        let mut gone = Vec::new();
        // Asked as hianime's own play asks the pages its rows name.
        let listed_by = crate::scraper::hianime::page_referer(
            self.state
                .providers
                .origin(crate::scraper::provider::ProviderId::Hianime),
        );
        for url in urls {
            let Some(pages) = crate::sources::registry::memory::pages_at(&self.state, url) else {
                continue;
            };
            match pages.resolve_at(url, quality, &listed_by).await {
                Ok(Some(stream)) => {
                    let mut served = self.served.lock().unwrap_or_else(|e| e.into_inner());
                    served.push_front((stream.url.clone(), url.clone()));
                    served.truncate(SERVED_KEPT);
                    return (Some(stream), gone);
                }
                Ok(None) => gone.push(url.clone()),
                Err(failed) => {
                    tracing::debug!(error = ?failed.error, "hianime memory: an address did not play");
                }
            }
        }
        (None, gone)
    }

    /// Episode `label` of `copy`, from its own remembered rows in
    /// `mode`.
    pub(super) async fn own_rows(
        &self,
        kitsu_id: &str,
        copy: &Copy,
        label: &str,
        mode: &str,
        quality: &str,
    ) -> Option<ResolvedStream> {
        let pool = &self.state.cache_pool;
        let kept = memory::current_episode(pool, kitsu_id, copy, label)?;
        let urls: Vec<String> = kept
            .rows
            .iter()
            .filter(|row| row.mode == mode)
            .map(|row| row.embed_url.clone())
            .collect();
        let (served, gone) = self.tried(&urls, quality).await;
        memory::forget_rows(pool, kitsu_id, &copy.key, label, &gone);
        served
    }

    /// Extra `label` of `copy`, at the numbered address by its row.
    pub(super) async fn guessed(
        &self,
        kitsu_id: &str,
        listing: &Listing,
        copy: &Copy,
        label: &str,
        mode: &str,
        quality: &str,
    ) -> Option<ResolvedStream> {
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
        let (served, gone) = self.tried(&urls, quality).await;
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
                memory::forget_guesses(pool, kitsu_id, &copy.key, label, mode);
            } else {
                memory::forget_extra(pool, kitsu_id, &copy.key, label);
            }
        }
        served
    }
}
