//! The extra tags a show's listing carried when the app last had that
//! listing at hand, kept per show key. A resolve — a play's, a
//! hand-off's, a download's, a warm's — records every version's listing
//! as it picks the show, whether or not the episode then serves
//! ([`Recorder`]); a probe and a range download record the listings
//! they pick, whatever they answer.
//!
//! A replay reads them to check the former number its cached row kept:
//! the row's resolve found the number free in the listing it had, and a
//! later listing of the same show may have come to tag another episode
//! with it ([`crate::commands::play_native_merge::former_on_replay`]).
//! A record lives as long as a cached row may ([`PLAY_RESOLUTION_TTL`])
//! from the last listing that wrote it, so a row's own resolve leaves a
//! record that outlives the row. Each record carries when its listing
//! was heard — the span from the pick's start to the pick, before the
//! appended-extras rule's reads — and a listing heard earlier never
//! replaces it; two whose spans overlap keep both listings' tags
//! ([`next_record`]).

use crate::app::AppState;
use crate::cache::ttl::PLAY_RESOLUTION_TTL;

pub(crate) fn key(show_key: &str) -> String {
    format!("{}{show_key}", crate::cache::families::LISTING_TAGS)
}

#[path = "listing_tags_record.rs"]
mod record;
#[cfg(test)]
pub(crate) use record::tick_for_tests;
pub use record::Hearing;
pub(crate) use record::{next_record, Begun, Order, Record};

/// Every read-then-write of a record is made under this one lock, so a
/// hearing compared against the stored one is compared against what is
/// stored when it writes.
static WRITE: std::sync::Mutex<()> = std::sync::Mutex::new(());

/// Record `tags`, the extra tags of `show_key`'s listing heard as
/// `heard` says, in the entry's numbering, as [`next_record`] decides
/// against what is stored: two walks of a show can overlap, and the one
/// that heard the listing first can write last. Best-effort: a write
/// that fails leaves the listing unknown to the next replay, which then
/// names no former number.
pub(crate) fn put(state: &AppState, show_key: &str, tags: &[String], heard: Hearing) {
    let _held = WRITE
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    let stored = crate::cache::meta_cache_get(&state.cache_pool, &key(show_key))
        .map(|b| b.and_then(|b| serde_json::from_str::<Record>(&b).ok()))
        .map_err(|_| ());
    let new = Record {
        heard,
        tags: tags.to_vec(),
    };
    let Some(record) = next_record(stored, new) else {
        return;
    };
    let Ok(body) = serde_json::to_string(&record) else {
        return;
    };
    if let Err(e) = crate::cache::meta_cache_put(
        &state.cache_pool,
        &key(show_key),
        &body,
        PLAY_RESOLUTION_TTL.as_secs(),
    ) {
        tracing::warn!(show_key, error = ?e, "listing tags write failed");
    }
}

/// Record the listing `episodes` of `show_key`, heard as `heard` says:
/// its extra tags in the entry's numbering.
pub(crate) fn record_listing(
    state: &AppState,
    show_key: &str,
    episodes: &[crate::scraper::provider::EpisodeRef],
    heard: Hearing,
) {
    put(
        state,
        show_key,
        &crate::commands::play_native_numbering::extra_episode_tags(episodes),
        heard,
    );
}

/// Hand `sink` every version's listing of `picked`, a pick of
/// `provider`'s, heard as `heard` says, each under its own show key.
pub(crate) fn hand_copies(
    sink: Option<&dyn ListingSink>,
    provider: crate::scraper::provider::ProviderId,
    picked: &crate::commands::play_native::PickedShow,
    heard: Hearing,
) {
    let Some(sink) = sink else {
        return;
    };
    for (hit, episodes) in picked.copies() {
        sink.heard(
            &crate::scraper::provider::ShowKey::new(provider, hit.slug.clone()).to_string(),
            episodes,
            heard,
        );
    }
}

/// Where a walk hands each listing it picks, as it picks it.
pub trait ListingSink: Send + Sync + std::fmt::Debug {
    /// `episodes`, the listing of `show_key` heard as `heard` says, is
    /// at hand.
    fn heard(
        &self,
        show_key: &str,
        episodes: &[crate::scraper::provider::EpisodeRef],
        heard: Hearing,
    );

    /// `picked`, everything one walk's pick read of a show with the
    /// server rows its client read on the way, is at hand. A sink that
    /// keeps none of it does nothing, which is the default.
    fn picked(&self, picked: &super::listing_picked::Picked<'_>) {
        let _ = picked;
    }
}

/// The sink that records each listing a walk picks ([`record_listing`]),
/// and keeps when it heard each show key's last, for the repairs that
/// run from the same listing once the walk is done.
pub(crate) struct Recorder<'s> {
    state: &'s AppState,
    heard: std::sync::Mutex<std::collections::HashMap<String, Hearing>>,
    /// The Kitsu entry what a pick reads is kept for, in the video
    /// sources' mode alone ([`Self::learning_for`]), with the moment
    /// the walk began on the history.
    learning: Option<(
        crate::offer::SourcesOn,
        String,
        crate::history::guard::Epoch,
    )>,
}

impl<'s> Recorder<'s> {
    /// A recorder into `state`'s store that has heard nothing yet.
    pub(crate) fn new(state: &'s AppState) -> Self {
        Self {
            state,
            heard: std::sync::Mutex::default(),
            learning: None,
        }
    }

    /// This recorder, handing what each pick reads of the Kitsu entry
    /// `kitsu_id` to the source that read it, to keep
    /// ([`crate::sources::registry::memory::learn`]) — when the launch
    /// runs the video sources — and putting right from it the stamps an
    /// earlier version wrote by a row's former tag. With the switch
    /// off, or with no entry, nothing is handed on.
    pub(crate) fn learning_for(mut self, kitsu_id: Option<&str>) -> Self {
        let on = match crate::offer::mode::mode(&self.state.flags.current()) {
            crate::offer::Mode::Sources(on) => Some(on),
            crate::offer::Mode::Legacy => None,
        };
        let history = &self.state.history_path;
        self.learning = on
            .zip(kitsu_id.filter(|id| !id.is_empty()))
            .map(|(on, id)| {
                let begun = crate::history::guard::Asked::now(history, Some(id)).begun;
                (on, id.to_string(), begun)
            });
        self
    }

    /// When the last listing of `show_key` this recorder took was heard.
    pub(crate) fn hearing(&self, show_key: &str) -> Option<Hearing> {
        self.heard
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .get(show_key)
            .copied()
    }
}

impl std::fmt::Debug for Recorder<'_> {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("listing_tags::Recorder")
    }
}

impl ListingSink for Recorder<'_> {
    fn heard(
        &self,
        show_key: &str,
        episodes: &[crate::scraper::provider::EpisodeRef],
        heard: Hearing,
    ) {
        self.heard
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .insert(show_key.to_string(), heard);
        record_listing(self.state, show_key, episodes, heard);
    }

    fn picked(&self, picked: &super::listing_picked::Picked<'_>) {
        let Some((on, kitsu_id, begun)) = &self.learning else {
            return;
        };
        let asked = crate::history::guard::Asked {
            begun: *begun,
            page: crate::history::kitsu_id_in(kitsu_id),
        };
        crate::history::guard::hold(&self.state.history_path, |held| {
            // A show removed from history since the walk began took what
            // was remembered of it, and its numbering, with its row
            // ([`crate::commands::play_native_record::stamp_numbering`]):
            // the walk writes none of it back. Decided under the lock
            // the removal holds while it forgets. The memory is kept per
            // Kitsu entry, so one removed copy keeps all of it from
            // being learned; numbering is kept per copy, so only the
            // removed copy's is left alone.
            let kept: Vec<_> = picked
                .copies
                .iter()
                .filter(|copy| !held.removed_since(asked, &copy.key))
                .collect();
            if kept.len() == picked.copies.len() {
                // When the pick was heard: every copy's listing was
                // handed on with the one hearing, before the pick.
                let heard = kept
                    .iter()
                    .filter_map(|copy| self.hearing(&copy.key))
                    .reduce(Hearing::spanning);
                crate::sources::registry::memory::learn(self.state, *on, kitsu_id, picked, heard);
            }
            // What a source remembers it may play from without resolving
            // anything, so a stamp an earlier version wrote with a row's
            // former tag is put right from the listing as it is kept, as
            // a resolve puts it right from the listing it resolved: a
            // play from memory leaves none that listing would.
            for copy in kept {
                crate::commands::numbering_offset::retag_from_listing(
                    self.state,
                    &copy.key,
                    copy.episodes,
                    picked.unread_past,
                    self.hearing(&copy.key),
                );
            }
        });
    }
}

/// The extra tags `show_key`'s listing last carried, or `None` when the
/// app has not had that listing at hand within the record's lifetime.
pub(crate) fn get(state: &AppState, show_key: &str) -> Option<Vec<String>> {
    let body = crate::cache::meta_cache_get(&state.cache_pool, &key(show_key)).ok()??;
    serde_json::from_str::<Record>(&body).ok().map(|r| r.tags)
}
