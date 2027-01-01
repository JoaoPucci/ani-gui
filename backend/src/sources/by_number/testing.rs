//! A site a test stands in for a source asked by number
//! ([`crate::provider_set::ProviderSet::with_site`]).

use crate::error::AniError;
use crate::scraper::direct::Staged;
use crate::scraper::provider::ResolvedStream;
use crate::sources::by_number::site::Pages;
use crate::sources::Audio;

/// A site that answers from what it was told it holds, and logs each
/// request it answers as the entry and episode asked, and each it
/// refuses as the episode.
#[derive(Default)]
pub(crate) struct StoodIn {
    /// The entry and its episodes the site holds, in every audio;
    /// `None` for everything.
    holding: std::sync::Mutex<Option<(u32, Vec<u32>)>>,
    asked: std::sync::Mutex<Vec<(u32, u32)>>,
    /// A history the site clears as its next resolve is out.
    clearing: std::sync::Mutex<Option<std::sync::Weak<crate::app::AppState>>>,
    /// Episodes whose pages answer with an error status, and the status.
    failing: std::sync::Mutex<Vec<(u32, u16)>>,
    /// The episodes whose pages it refused, in order: a refused request
    /// is not in [`Self::asked`].
    refused: std::sync::Mutex<Vec<u32>>,
    /// Where its streams are served from; `https://cdn.invalid` when
    /// unset.
    serving_at: Option<String>,
    /// The audio each resolve asked for, in order.
    resolved: std::sync::Mutex<Vec<Audio>>,
}

impl StoodIn {
    /// A site holding episodes `episodes` of entry `entry`, and
    /// nothing else.
    pub(crate) fn holding(entry: u32, episodes: impl IntoIterator<Item = u32>) -> Self {
        Self {
            holding: std::sync::Mutex::new(Some((entry, episodes.into_iter().collect()))),
            ..Self::default()
        }
    }

    /// Holds episodes `episodes` of entry `entry` from now on, and
    /// nothing else, as a site that has since added them would.
    pub(crate) fn now_holding(&self, entry: u32, episodes: impl IntoIterator<Item = u32>) {
        *self.holding.lock().expect("hook") = Some((entry, episodes.into_iter().collect()));
    }

    /// Answers the pages of `episode` with a server error from now on.
    pub(crate) fn failing_at(&self, episode: u32) {
        self.refusing_at(episode, 503);
    }

    /// Answers the pages of `episode` with `status` from now on.
    pub(crate) fn refusing_at(&self, episode: u32, status: u16) {
        self.failing.lock().expect("hook").push((episode, status));
    }

    /// The status the pages of `episode` answer with, when they fail,
    /// the refusal logged.
    fn fails(&self, episode: u32) -> Option<u16> {
        let status = self
            .failing
            .lock()
            .expect("hook")
            .iter()
            .find(|(at, _)| *at == episode)
            .map(|(_, status)| *status);
        if status.is_some() {
            self.refused.lock().expect("log").push(episode);
        }
        status
    }

    /// The episodes whose pages it refused, in order.
    pub(crate) fn refused(&self) -> Vec<u32> {
        self.refused.lock().expect("log").clone()
    }

    /// Clears `state`'s history as the site's next resolve is out, as
    /// a viewer clearing it meanwhile would.
    pub(crate) fn clearing_history(&self, state: &std::sync::Arc<crate::app::AppState>) {
        *self.clearing.lock().expect("hook") = Some(std::sync::Arc::downgrade(state));
    }

    /// The site, serving its streams from `base`: an episode's at
    /// `<base>/<entry>/<episode>/master.m3u8`, whatever the audio.
    pub(crate) fn serving_at(self, base: &str) -> Self {
        Self {
            serving_at: Some(base.to_string()),
            ..self
        }
    }

    /// The audio each resolve asked for, in order.
    pub(crate) fn resolved(&self) -> Vec<Audio> {
        self.resolved.lock().expect("log").clone()
    }

    /// What the site was asked, in order.
    pub(crate) fn asked(&self) -> Vec<(u32, u32)> {
        self.asked.lock().expect("log").clone()
    }

    fn holds(&self, entry: u32, episode: u32) -> bool {
        self.asked.lock().expect("log").push((entry, episode));
        self.holding
            .lock()
            .expect("hook")
            .as_ref()
            .is_none_or(|(held, episodes)| *held == entry && episodes.contains(&episode))
    }
}

#[async_trait::async_trait]
impl Pages for StoodIn {
    async fn has(&self, entry: u32, episode: u32, _audio: Audio) -> Result<bool, AniError> {
        if let Some(status) = self.fails(episode) {
            return Err(AniError::Upstream { status });
        }
        Ok(self.holds(entry, episode))
    }

    async fn resolve(
        &self,
        entry: u32,
        episode: u32,
        audio: Audio,
        _quality: &str,
    ) -> Result<Option<ResolvedStream>, Staged> {
        self.resolved.lock().expect("log").push(audio);
        let clearing = self.clearing.lock().expect("hook").take();
        if let Some(state) = clearing.and_then(|state| state.upgrade()) {
            crate::commands::history_clear(&state).expect("cleared");
        }
        if let Some(status) = self.fails(episode) {
            return Err(Staged {
                stage: crate::scraper::direct::Stage::Page,
                error: AniError::Upstream { status },
            });
        }
        let base = self.serving_at.as_deref().unwrap_or("https://cdn.invalid");
        Ok(self.holds(entry, episode).then(|| ResolvedStream {
            url: format!("{base}/{entry}/{episode}/master.m3u8"),
            referer: None,
            subtitles: Vec::new(),
            separate_audio: false,
            read_from: Default::default(),
        }))
    }
}

/// A site that holds everything (or every episode up to a reach),
/// answers after a moment, and logs when each request reached it.
#[derive(Default)]
pub(crate) struct Timed {
    /// The last episode it holds of any entry; `None` for every one.
    upto: Option<u32>,
    reached: std::sync::Mutex<Vec<tokio::time::Instant>>,
    /// The AniList class each request was made in: what the task
    /// that made it counts as with AniList's gate.
    classes: std::sync::Mutex<Vec<crate::meta::anilist_gate::Class>>,
}

impl Timed {
    /// A site holding episodes 1 to `upto` of every entry.
    pub(crate) fn upto(upto: u32) -> Self {
        Self {
            upto: Some(upto),
            ..Self::default()
        }
    }

    /// When each request reached the site, in order.
    pub(crate) fn reached(&self) -> Vec<tokio::time::Instant> {
        self.reached.lock().expect("log").clone()
    }

    /// The AniList class each request was made in, in order.
    pub(crate) fn classes(&self) -> Vec<crate::meta::anilist_gate::Class> {
        self.classes.lock().expect("log").clone()
    }
}

#[async_trait::async_trait]
impl Pages for Timed {
    async fn has(&self, _entry: u32, episode: u32, _audio: Audio) -> Result<bool, AniError> {
        self.reached
            .lock()
            .expect("log")
            .push(tokio::time::Instant::now());
        self.classes
            .lock()
            .expect("log")
            .push(crate::meta::anilist_gate::current_class());
        tokio::time::sleep(std::time::Duration::from_millis(100)).await;
        Ok(self.upto.is_none_or(|upto| episode <= upto))
    }

    async fn resolve(
        &self,
        _entry: u32,
        _episode: u32,
        _audio: Audio,
        _quality: &str,
    ) -> Result<Option<ResolvedStream>, Staged> {
        Ok(None)
    }
}
