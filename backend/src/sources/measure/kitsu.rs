//! What Kitsu says of a listed show: its entry, and the length of its
//! first episode, the length the length check holds a file to.
//!
//! Two requests a show, through the app's own Kitsu client: the
//! entry mapped to the show's MyAnimeList number, and the first page
//! of its episodes. Kitsu is not one of the sites the trusts are about,
//! so these are not paced with them, only counted.

use std::num::NonZeroU32;
use std::sync::atomic::{AtomicUsize, Ordering};

use crate::error::AniError;
use crate::meta::kitsu::{KitsuClient, KitsuEpisode};
use crate::sources::{EpisodeFacts, Filing, ShowQuery};

/// How many of the first episodes are asked for, to find episode 1
/// among them: Kitsu sorts by number, so it is first unless the entry
/// lists something before it.
const PAGE: u8 = 20;

/// What the re-measure asks of Kitsu.
#[async_trait::async_trait]
pub trait Lengths: Send + Sync {
    /// The show Kitsu maps to MyAnimeList number `mal`, filed alone on
    /// that entry so a source asked by number is asked for the entry's
    /// own episode 1, or `None` when Kitsu maps nothing to the number.
    ///
    /// # Errors
    /// Kitsu's failure.
    async fn show(&self, mal: u32) -> Result<Option<ShowQuery>, AniError>;

    /// How many requests were sent.
    fn asked(&self) -> usize;
}

/// [`Lengths`] through the app's Kitsu client.
pub struct Kitsu {
    client: KitsuClient,
    asked: AtomicUsize,
}

impl Kitsu {
    /// Asking through `client`.
    #[must_use]
    pub const fn new(client: KitsuClient) -> Self {
        Self {
            client,
            asked: AtomicUsize::new(0),
        }
    }
}

#[async_trait::async_trait]
impl Lengths for Kitsu {
    async fn show(&self, mal: u32) -> Result<Option<ShowQuery>, AniError> {
        self.asked.fetch_add(1, Ordering::Relaxed);
        let Some(entry) = self.client.lookup_by_mal_id(mal).await? else {
            return Ok(None);
        };
        self.asked.fetch_add(1, Ordering::Relaxed);
        let episodes = self.client.episodes(&entry.id, 1, PAGE).await?;
        Ok(Some(ShowQuery {
            kitsu_id: entry.id,
            title: entry.canonical_title,
            aliases: Vec::new(),
            mal_id: Some(mal),
            episode_count: entry.episode_count,
            year: None,
            subtype: entry.subtype,
            status: None,
            filing: Filing::Alone,
            episodes: first(&episodes).into_iter().collect(),
        }))
    }

    fn asked(&self) -> usize {
        self.asked.load(Ordering::Relaxed)
    }
}

/// Episode 1 among `episodes`, with its length.
fn first(episodes: &[KitsuEpisode]) -> Option<EpisodeFacts> {
    let one = episodes.iter().find(|row| row.number == Some(1))?;
    Some(EpisodeFacts {
        number: 1,
        length_minutes: one.length.and_then(NonZeroU32::new),
        aired_on: None,
    })
}

#[cfg(test)]
#[path = "kitsu_test.rs"]
mod tests;
