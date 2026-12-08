//! What a source's kept facts are kept under.
//!
//! Every fact a source keeps belongs to that source alone, for one
//! show in one audio ([`ShowScope`]): no source reads another's, and
//! nothing outside the sources writes them. The stores themselves
//! live beside what they keep: a source's health
//! ([`crate::sources::health`]), its episode notes
//! ([`crate::sources::notes`]), and what a source asked by number
//! keeps of a show ([`crate::sources::by_number::kept`]).

use super::{Audio, SourceId};

/// One source's facts about one show in one audio.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ShowScope<'a> {
    /// The source the facts are of.
    pub source: SourceId,
    /// The show, by its Kitsu id.
    pub kitsu_id: &'a str,
    /// The audio.
    pub audio: Audio,
}

impl<'a> ShowScope<'a> {
    /// The scope of `source`'s facts about Kitsu show `kitsu_id` in
    /// `audio`.
    #[must_use]
    pub const fn new(source: SourceId, kitsu_id: &'a str, audio: Audio) -> Self {
        Self {
            source,
            kitsu_id,
            audio,
        }
    }

    /// The scope as a cache key's tail, the Kitsu id last so that no
    /// id can run into what follows it.
    #[must_use]
    pub fn named(&self) -> String {
        self.named_with("")
    }

    /// The scope as a cache key's tail with `within` (an entry, an
    /// episode) between the audio and the Kitsu id.
    #[must_use]
    pub fn named_with(&self, within: &str) -> String {
        format!(
            "{}:{}:{within}:{}",
            self.source.label(),
            self.audio.mode(),
            self.kitsu_id
        )
    }
}

/// The present moment, in wall-clock seconds since 1970-01-01: what
/// every kept fact is stamped with, so a restart reads it as it was.
#[must_use]
pub fn now() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| d.as_secs())
}

#[cfg(test)]
#[path = "facts_test.rs"]
mod tests;
