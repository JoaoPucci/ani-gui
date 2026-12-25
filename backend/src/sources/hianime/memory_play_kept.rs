//! What of a show can be played from memory, said without asking any
//! site: what a page keeps offering while hianime cannot be asked.

use super::guess::{by_row, plays};
use super::memory::{self, memory_usable, Copy, Listing};
use super::Remembered;
use crate::sources::registry::memory::Readers;
use crate::sources::{Audio, KeptPlayable, ShowQuery, Version};

impl Remembered {
    /// Whether extra `extra` of `copy` can be played from memory in
    /// `mode`: from its own rows, or guessed at the numbered address
    /// by its row as [`Self::guessed`] would.
    pub(super) fn extra_playable(
        &self,
        readers: &Readers,
        kitsu_id: &str,
        listing: &Listing,
        copy: &Copy,
        extra: &memory::Extra,
        mode: &str,
    ) -> bool {
        let pool = &self.state.cache_pool;
        let own = memory::current_episode(pool, kitsu_id, copy, &extra.label)
            .is_some_and(|kept| kept.rows.iter().any(|row| plays(readers, row, mode)));
        let by_its_row = listing.guessed_by_its_row(&copy.key, extra)
            && !listing.guesses_gone(&copy.key, &extra.label, mode)
            && by_row(
                &memory::episodes(pool, kitsu_id, &copy.key),
                mode,
                extra.slot,
                |row| listing.counts_by_row(row),
            )
            .iter()
            .any(|url| readers.read(url));
        own || by_its_row
    }

    /// Whether copy `copy` has a remembered row in `mode` that plays.
    pub(super) fn copy_playable(
        &self,
        readers: &Readers,
        kitsu_id: &str,
        copy: &Copy,
        mode: &str,
    ) -> bool {
        memory::current_episodes(&self.state.cache_pool, kitsu_id, copy)
            .iter()
            .any(|(_, episode)| episode.rows.iter().any(|row| plays(readers, row, mode)))
    }

    /// What of `show` in `audio` can be played from memory, asking no
    /// site ([`crate::sources::Source::kept_playable`]).
    pub(super) fn kept(&self, show: &ShowQuery, audio: Audio) -> KeptPlayable {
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
}
