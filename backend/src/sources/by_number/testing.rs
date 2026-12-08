//! A site a test stands in for a source asked by number
//! ([`crate::provider_set::ProviderSet::with_site`]).

use crate::error::AniError;
use crate::scraper::direct::Staged;
use crate::scraper::provider::ResolvedStream;
use crate::sources::by_number::site::Pages;
use crate::sources::Audio;

/// A site that answers from what it was told it holds, and logs each
/// request as the entry and episode asked.
#[derive(Default)]
pub(crate) struct StoodIn {
    /// The entry and its episodes the site holds, in every audio;
    /// `None` for everything.
    holding: Option<(u32, Vec<u32>)>,
    asked: std::sync::Mutex<Vec<(u32, u32)>>,
}

impl StoodIn {
    /// A site holding episodes `episodes` of entry `entry`, and
    /// nothing else.
    pub(crate) fn holding(entry: u32, episodes: impl IntoIterator<Item = u32>) -> Self {
        Self {
            holding: Some((entry, episodes.into_iter().collect())),
            asked: std::sync::Mutex::default(),
        }
    }

    /// What the site was asked, in order.
    pub(crate) fn asked(&self) -> Vec<(u32, u32)> {
        self.asked.lock().expect("log").clone()
    }

    fn holds(&self, entry: u32, episode: u32) -> bool {
        self.asked.lock().expect("log").push((entry, episode));
        self.holding
            .as_ref()
            .is_none_or(|(held, episodes)| *held == entry && episodes.contains(&episode))
    }
}

#[async_trait::async_trait]
impl Pages for StoodIn {
    async fn has(&self, entry: u32, episode: u32, _audio: Audio) -> Result<bool, AniError> {
        Ok(self.holds(entry, episode))
    }

    async fn resolve(
        &self,
        entry: u32,
        episode: u32,
        _audio: Audio,
        _quality: &str,
    ) -> Result<Option<ResolvedStream>, Staged> {
        Ok(self.holds(entry, episode).then(|| ResolvedStream {
            url: format!("https://cdn.invalid/{entry}/{episode}/master.m3u8"),
            referer: None,
            subtitles: Vec::new(),
        }))
    }
}
