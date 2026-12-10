//! What hianime taught, played without hianime: a remembered copy or
//! extra is played at the address hianime's rows named, through the
//! reader of the site the address is on ([`crate::sources::registry::memory::pages_at`]),
//! with no request to hianime's site.
//!
//! An episode is played from its own remembered rows in the audio
//! asked, in hianime's order; a row on a host no site here reads, or
//! on one whose site cannot be built, is passed over, and offers
//! nothing. An extra with no rows of its own
//! is played at the numbered address by its row, guessed from a
//! remembered row of the same copy that names its own row, where its
//! row is its address ([`super::memory::Listing::by_its_row`]): an
//! extra appended to a listing with no extra before its last whole
//! episode, or any extra once a row read for the episode after one
//! listed mid-season has shown the numbered address counts by row.
//!
//! What it serves is named as the released play names it: an episode
//! past a count no reading reached as unverified, a recap by the
//! number an earlier version gave it too. A stream it served is
//! measured by the site whose address served it.
//!
//! An address that answers that it is gone is forgotten
//! ([`super::memory::forget_rows`]). An extra whose guessed addresses
//! in an audio all answer gone is no longer guessed or offered in that
//! audio ([`super::memory::forget_guesses`]) when it has rows of its
//! own that play, and otherwise leaves the listing
//! ([`super::memory::forget_extra`]), either until hianime's listing
//! is read again. Any other failure keeps what is
//! remembered. Nothing here is hianime's site answering, so nothing is
//! recorded in its health.

use std::sync::Arc;

use async_trait::async_trait;

use super::memory::{self, memory_usable, Copy, Listing};
use super::memory_listing::{numbered, renumbered};
use crate::app::AppState;
use crate::commands::play_native_versions::VersionKind;
use crate::scraper::provider::ResolvedStream;
use crate::sources::contract::ListedRow;
use crate::sources::listing::Memory;
use crate::sources::registry::memory::Readers;
use crate::sources::{Audio, EpisodeAsk, KeptPlayable, Served, ShowQuery, Version};

/// How many streams served from memory are kept to measure: the play
/// measures the stream it was just served.
const SERVED_KEPT: usize = 16;

/// hianime's memory, as its listing source asks it.
pub struct Remembered {
    state: Arc<AppState>,
    /// The streams served from memory last, each with the address that
    /// served it: measured by that address's site, not hianime's.
    served: std::sync::Mutex<std::collections::VecDeque<(String, String)>>,
}

impl Remembered {
    /// The memory kept in `state`'s cache.
    #[must_use]
    pub fn new(state: Arc<AppState>) -> Self {
        Self {
            state,
            served: std::sync::Mutex::new(std::collections::VecDeque::new()),
        }
    }

    /// The sites a remembered address can be played on here.
    fn readers(&self) -> Readers {
        Readers::of(&self.state)
    }

    /// Whether the viewer switched hianime off.
    fn off(&self) -> bool {
        let config = crate::config::read_config(&self.state.config_path).unwrap_or_default();
        !crate::sources::switches::switches(&config.sources_off).is_on(super::DESCRIPTOR.id)
    }

    /// The first of `urls` that plays at `quality`, with every one
    /// asked before it that answered gone.
    async fn tried(&self, urls: &[String], quality: &str) -> (Option<ResolvedStream>, Vec<String>) {
        let mut gone = Vec::new();
        for url in urls {
            let Some(pages) = crate::sources::registry::memory::pages_at(&self.state, url) else {
                continue;
            };
            match pages.resolve_at(url, quality).await {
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
    async fn own_rows(
        &self,
        kitsu_id: &str,
        copy: &Copy,
        label: &str,
        mode: &str,
        quality: &str,
    ) -> Option<ResolvedStream> {
        let pool = &self.state.cache_pool;
        let kept = memory::episode(pool, kitsu_id, &copy.key, label)?;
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
    async fn guessed(
        &self,
        kitsu_id: &str,
        listing: &Listing,
        copy: &Copy,
        label: &str,
        mode: &str,
        quality: &str,
    ) -> Option<ResolvedStream> {
        let extra = copy.extras.iter().find(|extra| extra.label == label)?;
        if !listing.by_its_row(extra) || listing.guesses_gone(&copy.key, label, mode) {
            return None;
        }
        let pool = &self.state.cache_pool;
        let urls = by_row(
            &memory::episodes(pool, kitsu_id, &copy.key),
            mode,
            extra.slot,
        );
        if urls.is_empty() {
            return None;
        }
        let (served, gone) = self.tried(&urls, quality).await;
        if served.is_none() && gone.len() == urls.len() {
            // Gone at every guess: with rows of its own that play, the
            // extra stays for them and is not guessed in this audio
            // again; with none, it is no longer where its row was.
            let readers = self.readers();
            let own_rows = memory::episode(pool, kitsu_id, &copy.key, label)
                .is_some_and(|kept| kept.rows.iter().any(|row| readers.read(&row.embed_url)));
            if own_rows {
                memory::forget_guesses(pool, kitsu_id, &copy.key, label, mode);
            } else {
                memory::forget_extra(pool, kitsu_id, &copy.key, label);
            }
        }
        served
    }
}

/// The addresses of row `slot` in `mode`, guessed from `episodes`'
/// rows: each remembered numbered address that names its own
/// episode's row, moved to `slot`, once each.
fn by_row(episodes: &[(String, memory::Episode)], mode: &str, slot: u32) -> Vec<String> {
    let mut urls: Vec<String> = Vec::new();
    for (_, episode) in episodes {
        for row in episode.rows.iter().filter(|row| row.mode == mode) {
            let names_its_row = numbered(&row.embed_url).is_some_and(|(_, n)| n == episode.slot);
            let moved = names_its_row
                .then(|| renumbered(&row.embed_url, episode.slot, slot))
                .flatten();
            if let Some(url) = moved.filter(|url| !urls.contains(url)) {
                urls.push(url);
            }
        }
    }
    urls
}

/// Whether `ask` of `show` is asked of the memory before hianime's
/// site: a copy other than the standard one, an episode with no whole
/// number (an extra), or one past the catalogue's count.
fn asked_first(show: &ShowQuery, ask: &EpisodeAsk) -> bool {
    let named = ask
        .version
        .as_deref()
        .is_some_and(|label| label != VersionKind::Standard.as_str());
    let past = match ask.number() {
        None => true,
        Some(n) => show.episode_count.is_some_and(|count| n > count),
    };
    named || past
}

/// Whether `row` plays from memory in `mode`: it is in that audio, on
/// the host of a site that can be built here.
fn plays(readers: &Readers, row: &memory::Row, mode: &str) -> bool {
    row.mode == mode && readers.read(&row.embed_url)
}

/// The copy a label names.
fn kind_of(label: Option<&str>) -> Option<VersionKind> {
    [VersionKind::Standard, VersionKind::Uncensored]
        .into_iter()
        .find(|kind| Some(kind.as_str()) == label)
}

impl Remembered {
    /// Whether extra `extra` of `copy` can be played from memory in
    /// `mode`: from its own rows, or guessed at the numbered address
    /// by its row as [`Self::guessed`] would.
    fn extra_playable(
        &self,
        readers: &Readers,
        kitsu_id: &str,
        listing: &Listing,
        copy: &Copy,
        extra: &memory::Extra,
        mode: &str,
    ) -> bool {
        let pool = &self.state.cache_pool;
        let own = memory::episode(pool, kitsu_id, &copy.key, &extra.label)
            .is_some_and(|kept| kept.rows.iter().any(|row| plays(readers, row, mode)));
        let by_its_row = listing.by_its_row(extra)
            && !listing.guesses_gone(&copy.key, &extra.label, mode)
            && by_row(
                &memory::episodes(pool, kitsu_id, &copy.key),
                mode,
                extra.slot,
            )
            .iter()
            .any(|url| readers.read(url));
        own || by_its_row
    }

    /// Whether copy `copy` has a remembered row in `mode` that plays.
    fn copy_playable(&self, readers: &Readers, kitsu_id: &str, copy: &Copy, mode: &str) -> bool {
        memory::episodes(&self.state.cache_pool, kitsu_id, &copy.key)
            .iter()
            .any(|(_, episode)| episode.rows.iter().any(|row| plays(readers, row, mode)))
    }
}

#[async_trait]
impl Memory for Remembered {
    fn kept_playable(&self, show: &ShowQuery, audio: Audio) -> KeptPlayable {
        if !memory_usable(self.off()) {
            return KeptPlayable::default();
        }
        let Some(kitsu_id) = Some(show.kitsu_id.as_str()).filter(|id| !id.is_empty()) else {
            return KeptPlayable::default();
        };
        let Some(listing) = memory::listing(&self.state.cache_pool, kitsu_id) else {
            return KeptPlayable::default();
        };
        let mode = audio.mode();
        let readers = self.readers();
        let extras = listing.numbered().map_or_else(Vec::new, |copy| {
            copy.extras
                .iter()
                .filter(|extra| {
                    self.extra_playable(&readers, kitsu_id, &listing, copy, extra, mode)
                })
                .map(|extra| extra.label.clone())
                .collect()
        });
        let numbered = listing.numbered().map(|copy| copy.key.as_str());
        let another = listing.copies.iter().any(|copy| {
            Some(copy.key.as_str()) != numbered
                && self.copy_playable(&readers, kitsu_id, copy, mode)
        });
        let versions = if another && listing.copies.len() > 1 {
            listing
                .copies
                .iter()
                .filter_map(|copy| {
                    Some(Version {
                        label: copy.label.clone()?,
                        key: copy.key.clone(),
                        in_audio: self
                            .copy_playable(&readers, kitsu_id, copy, mode)
                            .then_some(true),
                    })
                })
                .collect()
        } else {
            Vec::new()
        };
        KeptPlayable { extras, versions }
    }

    fn first(&self, show: &ShowQuery, ask: &EpisodeAsk) -> bool {
        asked_first(show, ask)
    }

    async fn measure(&self, served: &Served) -> Option<Option<f64>> {
        let page = {
            let kept = self.served.lock().unwrap_or_else(|e| e.into_inner());
            kept.iter()
                .find(|(stream, _)| *stream == served.stream.url)
                .map(|(_, page)| page.clone())?
        };
        let pages = crate::sources::registry::memory::pages_at(&self.state, &page)?;
        Some(pages.length(&served.stream).await)
    }

    async fn serve(&self, show: &ShowQuery, ask: &EpisodeAsk) -> Option<Served> {
        if !memory_usable(self.off()) {
            return None;
        }
        let kitsu_id = Some(show.kitsu_id.as_str()).filter(|id| !id.is_empty())?;
        let listing = memory::listing(&self.state.cache_pool, kitsu_id)?;
        let copy = listing.copy(ask.version.as_deref())?;
        let label = ask.episode.trim();
        let mode = ask.audio.mode();
        let stream = match self
            .own_rows(kitsu_id, copy, label, mode, &ask.quality)
            .await
        {
            Some(stream) => stream,
            None => {
                self.guessed(kitsu_id, &listing, copy, label, mode, &ask.quality)
                    .await?
            }
        };
        // As the released play says: an episode past a count no
        // reading reached may be an extra, and is not verified.
        let unverified = listing.unread_past
            && ask
                .number()
                .zip(show.episode_count)
                .is_some_and(|(n, count)| n > count);
        Some(Served {
            stream,
            length_secs: None,
            audio_languages: Vec::new(),
            listed: Some(ListedRow {
                title: listing.title.clone(),
                episode: label.to_string(),
                former: listing.former(&copy.key, label).map(str::to_string),
                unverified,
                copy: kind_of(copy.label.as_deref()),
            }),
        })
    }
}

#[cfg(test)]
#[path = "memory_play_prop_test.rs"]
mod prop_tests;
