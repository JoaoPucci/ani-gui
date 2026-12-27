//! What hianime taught, played without hianime: a remembered copy or
//! extra is played at the address hianime's rows named, through the
//! reader of the site the address is on ([`crate::sources::registry::memory::pages_at`]),
//! with no request to hianime's site.
//!
//! An episode is played from its own remembered rows in the audio
//! asked, in hianime's order; a row on a host no site here reads, or
//! on one whose site cannot be built, is passed over, and offers
//! nothing. An extra of the numbered copy with no rows of its own
//! is played at the numbered address by its row, guessed from a
//! remembered row of that copy that names its own row, where its
//! row is its address ([`super::memory::Listing::guessed_by_its_row`]):
//! an extra appended to a listing with no extra before its last whole
//! episode, or any extra once a row read for the episode after one
//! listed mid-season has shown the numbered address counts by row. Only
//! the numbered copy's rows say how its address counts, so another
//! copy's extra is played from its own rows alone.
//!
//! It answers within its time: the ask's budget with hianime closed,
//! the memory's share of it with hianime open
//! ([`crate::sources::listing`]). Every address but the last is asked
//! in a window of its own within that time, as the native walk windows
//! a show's servers, so one that never answers leaves the rest theirs.
//!
//! The episode asked is found as its copy's listing numbers it now, or
//! by the number an earlier version gave it
//! ([`super::memory::Listing::listed_as`]), and every page is asked as
//! hianime's own play asks the pages its rows name.
//!
//! What it serves is named as the released play names it: under the
//! title of the copy that plays, an episode past a count no reading of
//! that copy reached as unverified, a recap by the number an earlier
//! version gave it too. The copy played gets its numbering stamped as
//! the released play stamps it. A stream it served is
//! measured by the site whose address served it.
//!
//! An address that answers that it is gone is forgotten
//! ([`super::memory::forget_rows`]). An extra whose guessed addresses
//! in an audio all answer gone is no longer guessed in that audio, and
//! is offered there only from rows of its own
//! ([`super::memory::forget_guesses`]), when it has rows of its own
//! that play or a guess still to ask in another audio. Otherwise it
//! leaves the listing ([`super::memory::forget_extra`]). Either holds
//! until a read of hianime's listing is kept, and neither touches a listing
//! read while the guesses were out that moved the extra to another row.
//! Any other failure keeps what is remembered. Nothing here is hianime's site answering, so nothing is
//! recorded in its health.

use std::sync::Arc;

use async_trait::async_trait;

use super::memory::{self, memory_usable};
#[cfg(test)]
use super::memory_listing::numbered;

#[path = "memory_play_fetch.rs"]
mod fetch;

#[path = "memory_play_asked.rs"]
mod asked;

#[path = "memory_play_guess.rs"]
mod guess;
use guess::{asked_first, kind_of};
#[cfg(test)]
use guess::{by_row, guessable_elsewhere};

#[path = "memory_play_kept.rs"]
mod kept;

#[path = "memory_play_embeds.rs"]
mod embeds;

#[path = "memory_play_captioned.rs"]
mod captioned;
use crate::app::AppState;
#[cfg(test)]
use crate::commands::play_native_versions::VersionKind;
use crate::sources::contract::ListedRow;
use crate::sources::listing::Memory;
use crate::sources::registry::memory::Readers;
use crate::sources::{Audio, Cx, EpisodeAsk, KeptPlayable, Served, ShowQuery};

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

    /// Stamp `copy`'s numbering offset, for a copy with none yet, as
    /// the released play stamps the copy it played: unless the show was
    /// removed from history since `asked` began, the removal having
    /// taken its numbering with the row
    /// ([`crate::commands::play_native_record::stamp_numbering`]). The
    /// stamps an earlier version wrote by a former tag were put right
    /// when the listing was learned.
    fn stamp_numbering(&self, copy: &memory::Copy, asked: crate::history::guard::Asked<'_>) {
        let state = &self.state;
        crate::history::guard::hold(&state.history_path, |held| {
            if !held.removed_since(asked, &copy.key)
                && !crate::commands::numbering_offset::has(state, &copy.key)
            {
                crate::commands::numbering_offset::put(state, &copy.key, copy.offset);
            }
        });
    }

    /// Whether the viewer switched hianime off.
    fn off(&self) -> bool {
        let config = crate::config::read_config(&self.state.config_path).unwrap_or_default();
        !crate::sources::switches::switches(&config.sources_off).is_on(super::DESCRIPTOR.id)
    }
}

#[async_trait]
impl Memory for Remembered {
    fn kept_playable(&self, show: &ShowQuery, audio: Audio) -> KeptPlayable {
        self.kept(show, audio)
    }

    fn first(&self, show: &ShowQuery, ask: &EpisodeAsk) -> bool {
        asked_first(show, ask)
    }

    async fn embeds(
        &self,
        cx: &Cx,
        show: &ShowQuery,
        audio: Audio,
        episode: u32,
    ) -> Option<Vec<String>> {
        self.embedded(cx, show, audio, episode).await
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
        let asked = crate::history::guard::Asked::now(&self.state.history_path, Some(kitsu_id));
        let listing = memory::listing(&self.state.cache_pool, kitsu_id)?;
        let copy = listing.copy(ask.version.as_deref())?;
        // Asked by the number an earlier version gave it, an episode is
        // looked up, and named, as the listing numbers it now.
        let label = listing.listed_as(copy, &ask.episode)?;
        let label = label.as_str();
        let mode = ask.audio.mode();
        // Its rows and its guesses, within the ask's budget: the whole
        // of it with the site closed, the memory's share with it open
        // ([`crate::sources::listing`]).
        let wanted = asked::Wanted {
            kitsu_id,
            mode,
            quality: &ask.quality,
            by: tokio::time::Instant::now() + ask.budget.total,
        };
        // Time is held back for the guesses that follow the rows.
        let after = self.guesses_asked(&wanted, &listing, copy, label);
        let stream = match self.own_rows(&wanted, copy, label, after).await {
            Some(stream) => stream,
            None => self.guessed(&wanted, &listing, copy, label).await?,
        };
        self.stamp_numbering(copy, asked);
        // As the released play says: an episode past a count no
        // reading reached may be an extra, and is not verified. With no
        // count from the catalogue now, the count the copy's listing
        // was read to stands.
        let unverified = copy.unread_past.is_some_and(|read_to| {
            label
                .parse::<u32>()
                .is_ok_and(|n| n > show.episode_count.unwrap_or(read_to))
        });
        Some(Served {
            stream,
            length_secs: None,
            audio_languages: Vec::new(),
            listed: Some(ListedRow {
                title: copy.title.clone(),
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
