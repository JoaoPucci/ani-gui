//! What hianime taught, played without hianime: a remembered copy or
//! extra is played at the address hianime's rows named, through the
//! reader of the site the address is on ([`crate::sources::registry::memory::pages_at`]),
//! with no request to hianime's site.
//!
//! An episode is played from its own remembered rows in the audio
//! asked, in hianime's order. An extra with no rows of its own is
//! played at the numbered address by its row, guessed from a
//! remembered row of the same copy that names its own row: measured
//! for an extra appended past the last whole episode, and taken for
//! one listed mid-season only once a row read for the episode after it
//! has shown the numbered address counts by row.
//!
//! An address that answers that it is gone is forgotten
//! ([`super::memory::forget_rows`]); an extra whose guessed addresses
//! all answer gone leaves the listing until hianime lists it again
//! ([`super::memory::forget_extra`]). Any other failure keeps what is
//! remembered. Nothing here is hianime's site answering, so nothing is
//! recorded in its health.

use std::sync::Arc;

use async_trait::async_trait;

use super::memory::{self, memory_usable, Alignment, Copy, Listing};
use super::memory_listing::{numbered, renumbered};
use crate::app::AppState;
use crate::commands::play_native_versions::VersionKind;
use crate::scraper::provider::ResolvedStream;
use crate::sources::contract::ListedRow;
use crate::sources::listing::Memory;
use crate::sources::{Audio, EpisodeAsk, KeptPlayable, Served, ShowQuery, Version};

/// hianime's memory, as its listing source asks it.
pub struct Remembered {
    state: Arc<AppState>,
}

impl Remembered {
    /// The memory kept in `state`'s cache.
    #[must_use]
    pub const fn new(state: Arc<AppState>) -> Self {
        Self { state }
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
                Ok(Some(stream)) => return (Some(stream), gone),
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
        if !(extra.appended || listing.alignment == Alignment::Misaligned) {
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
            memory::forget_extra(pool, kitsu_id, &copy.key, label);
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
        kitsu_id: &str,
        listing: &Listing,
        copy: &Copy,
        extra: &memory::Extra,
        mode: &str,
    ) -> bool {
        let pool = &self.state.cache_pool;
        let own = memory::episode(pool, kitsu_id, &copy.key, &extra.label)
            .is_some_and(|kept| kept.rows.iter().any(|row| row.mode == mode));
        let by_its_row = (extra.appended || listing.alignment == Alignment::Misaligned)
            && !by_row(
                &memory::episodes(pool, kitsu_id, &copy.key),
                mode,
                extra.slot,
            )
            .is_empty();
        own || by_its_row
    }

    /// Whether copy `copy` has a remembered row in `mode`.
    fn copy_playable(&self, kitsu_id: &str, copy: &Copy, mode: &str) -> bool {
        memory::episodes(&self.state.cache_pool, kitsu_id, &copy.key)
            .iter()
            .any(|(_, episode)| episode.rows.iter().any(|row| row.mode == mode))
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
        let extras = listing.numbered().map_or_else(Vec::new, |copy| {
            copy.extras
                .iter()
                .filter(|extra| self.extra_playable(kitsu_id, &listing, copy, extra, mode))
                .map(|extra| extra.label.clone())
                .collect()
        });
        let numbered = listing.numbered().map(|copy| copy.key.as_str());
        let another = listing.copies.iter().any(|copy| {
            Some(copy.key.as_str()) != numbered && self.copy_playable(kitsu_id, copy, mode)
        });
        let versions = if another && listing.copies.len() > 1 {
            listing
                .copies
                .iter()
                .filter_map(|copy| {
                    Some(Version {
                        label: copy.label.clone()?,
                        key: copy.key.clone(),
                        in_audio: listing.carries(&copy.key, mode).then_some(true),
                    })
                })
                .collect()
        } else {
            Vec::new()
        };
        KeptPlayable { extras, versions }
    }

    fn first(&self, show: &ShowQuery, ask: &EpisodeAsk) -> bool {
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
        Some(Served {
            stream,
            length_secs: None,
            audio_languages: Vec::new(),
            listed: Some(ListedRow {
                title: listing.title.clone(),
                episode: label.to_string(),
                former: None,
                unverified: false,
                copy: kind_of(copy.label.as_deref()),
            }),
        })
    }
}
