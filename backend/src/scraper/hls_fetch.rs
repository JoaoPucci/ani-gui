//! Who fetches the playlists the quality selection reads — split from
//! [`super`] so each file stays inside the complexity ratchet's
//! per-file bar.

use crate::error::Result;
use crate::scraper::provider::Provider;

/// What the quality selection asks of whoever fetches its playlists
/// ([`super::stream_url`]): a playlist's body, alone and beside the
/// URL that served it, and nothing else. Every [`Provider`] is one, by
/// its own [`Provider::playlist`] and [`Provider::playlist_at`]. The
/// walk of the embed hosts is one too, fetching through its own
/// transport ([`crate::scraper::embed_hosts::HostWalk`]), so a
/// server's stream is validated with no provider in hand.
#[async_trait::async_trait]
pub trait PlaylistFetch: Send + Sync {
    /// A playlist body, fetched with `referer` when the source named
    /// one, challenge pages and non-success statuses refused as typed
    /// upstream errors — [`Provider::playlist`]'s contract.
    ///
    /// # Errors
    /// Upstream refusals and transport errors.
    async fn fetch_playlist(&self, url: &str, referer: Option<&str>) -> Result<String>;

    /// [`Self::fetch_playlist`] together with the URL the body was
    /// served from — [`Provider::playlist_at`]'s contract: the
    /// selection joins a rendition to this URL rather than the one
    /// asked for.
    ///
    /// # Errors
    /// As [`Self::fetch_playlist`].
    async fn fetch_playlist_at(&self, url: &str, referer: Option<&str>)
        -> Result<(String, String)>;
}

#[async_trait::async_trait]
impl<P: Provider + ?Sized> PlaylistFetch for P {
    async fn fetch_playlist(&self, url: &str, referer: Option<&str>) -> Result<String> {
        self.playlist(url, referer).await
    }

    async fn fetch_playlist_at(
        &self,
        url: &str,
        referer: Option<&str>,
    ) -> Result<(String, String)> {
        self.playlist_at(url, referer).await
    }
}
