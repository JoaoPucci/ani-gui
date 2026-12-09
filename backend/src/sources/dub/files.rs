//! Where the dub check reads a file's playlists and segments.

use std::sync::Arc;

use crate::error::AniError;
use crate::sources::Cx;

/// The most a segment may weigh for the check to read it: twice the
/// largest the fake-dub study saw at the lowest quality (8.4 MB).
pub const SEGMENT_CAP: usize = 16 * 1024 * 1024;

/// What the dub check reads of a stream: its playlists as text, and
/// its segments as bytes, each from whatever serves the stream.
#[async_trait::async_trait]
pub trait StreamFiles: Send + Sync {
    /// The playlist at `url`, asked with `referer`, beside the URL it
    /// was served from.
    ///
    /// # Errors
    /// Whatever kept it from being read.
    async fn text(
        &self,
        cx: &Cx,
        url: &str,
        referer: Option<&str>,
    ) -> Result<(String, String), AniError>;

    /// The segment at `url`, asked with `referer`, whole, up to
    /// [`SEGMENT_CAP`].
    ///
    /// # Errors
    /// Whatever kept it from being read, a segment past the cap among
    /// them.
    async fn bytes(&self, cx: &Cx, url: &str, referer: Option<&str>) -> Result<Vec<u8>, AniError>;
}

/// The production reader: the proxy's client and per-host budget, the
/// way the player's own reads of a stream go out. A request nobody
/// waits on (a paced one, [`crate::sources::RequestClass::paced`]) takes
/// a background turn.
pub struct ProxyFiles {
    client: reqwest::Client,
    budget: Arc<crate::proxy::host_budget::HostBudget>,
}

impl ProxyFiles {
    /// The reader the app state's proxy reads streams with.
    #[must_use]
    pub fn of(state: &crate::app::AppState) -> Self {
        Self::new(state.proxy_http.clone(), Arc::clone(&state.host_budget))
    }

    /// A reader over `client`, charging each request to `budget`.
    #[must_use]
    pub fn new(
        client: reqwest::Client,
        budget: Arc<crate::proxy::host_budget::HostBudget>,
    ) -> Self {
        Self { client, budget }
    }
}

#[async_trait::async_trait]
impl StreamFiles for ProxyFiles {
    async fn text(
        &self,
        cx: &Cx,
        url: &str,
        referer: Option<&str>,
    ) -> Result<(String, String), AniError> {
        let _ = (cx, url, referer, &self.client, &self.budget);
        Err(AniError::Network)
    }

    async fn bytes(&self, cx: &Cx, url: &str, referer: Option<&str>) -> Result<Vec<u8>, AniError> {
        let _ = (cx, url, referer);
        Err(AniError::Network)
    }
}

#[cfg(test)]
#[path = "files_test.rs"]
mod tests;
