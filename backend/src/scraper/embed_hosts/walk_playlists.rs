//! The playlists of a server's chain, fetched by the walk itself —
//! split from the walk so each file stays inside the complexity
//! ratchet's per-file bar.

use crate::error::Result;
use crate::scraper::fetch::{Fetch, FetchRequest};
use crate::scraper::hls::PlaylistFetch;

use super::HostWalk;

/// The master and the rendition are the last two requests of a
/// server's chain, and the walk makes them as it makes the embed page
/// and the sources request before them ([`HostWalk::page`]): through
/// its own transport, with the URL of each recorded as the one last
/// asked. That is what the walk's verdicts read — the host a failure
/// is named for, the instant of the attempt that produced it, and
/// whether a request cut off at its window was still held at the gate
/// — so the walk asks its caller for nothing to fetch them with.
#[async_trait::async_trait]
impl<F: Fetch> PlaylistFetch for HostWalk<F> {
    async fn fetch_playlist(&self, url: &str, referer: Option<&str>) -> Result<String> {
        self.fetch_playlist_at(url, referer)
            .await
            .map(|(body, _)| body)
    }

    /// The playlist beside the URL that served it: the transport
    /// follows redirects and reports where it ended, so a master the
    /// CDN has moved is read from where it landed.
    async fn fetch_playlist_at(
        &self,
        url: &str,
        referer: Option<&str>,
    ) -> Result<(String, String)> {
        let mut req = FetchRequest::get(url);
        if let Some(r) = referer {
            req = req.header("Referer", r);
        }
        self.page(&req).await.map(|page| (page.body, page.url))
    }
}
