//! Where the dub check reads a file's playlists and segments.

use std::sync::Arc;

use crate::error::AniError;
use crate::scraper::hls::ByteRange;
use crate::sources::Cx;

#[path = "files_range.rs"]
mod range_read;
use range_read::{answered, asked, within, Answer};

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
    /// `SEGMENT_CAP`.
    ///
    /// # Errors
    /// Whatever kept it from being read, a segment past the cap among
    /// them.
    async fn bytes(&self, cx: &Cx, url: &str, referer: Option<&str>) -> Result<Vec<u8>, AniError>;

    /// The bytes `range` names of what `url` serves, asked with
    /// `referer`. By default, what `url` serves read whole, up to the
    /// cap, and the range taken from it.
    ///
    /// # Errors
    /// As [`Self::bytes`], and a range past the last byte served.
    async fn range(
        &self,
        cx: &Cx,
        url: &str,
        referer: Option<&str>,
        range: ByteRange,
    ) -> Result<Vec<u8>, AniError> {
        within(&self.bytes(cx, url, referer).await?, range)
    }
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
        let url = parsed(url)?;
        let (body, _, served_from) = crate::proxy::upstream::fetch_text(
            &self.client,
            &self.budget,
            admission(cx),
            &url,
            referer.unwrap_or_default(),
        )
        .await?;
        Ok((
            String::from_utf8_lossy(&body).into_owned(),
            served_from.to_string(),
        ))
    }

    async fn bytes(&self, cx: &Cx, url: &str, referer: Option<&str>) -> Result<Vec<u8>, AniError> {
        self.read(cx, url, referer, None)
            .await
            .map(|(body, _)| body)
    }

    /// Asked by a `Range` header, as the player asks ([`answered`]).
    async fn range(
        &self,
        cx: &Cx,
        url: &str,
        referer: Option<&str>,
        range: ByteRange,
    ) -> Result<Vec<u8>, AniError> {
        let (body, answer) = self.read(cx, url, referer, Some(range)).await?;
        answered(body, answer, range)
    }
}

impl ProxyFiles {
    /// What `url` serves, asked with `referer` and for `range` when one
    /// is given, up to the cap, beside how the host answered.
    async fn read(
        &self,
        cx: &Cx,
        url: &str,
        referer: Option<&str>,
        range: Option<ByteRange>,
    ) -> Result<(Vec<u8>, Answer), AniError> {
        let url = parsed(url)?;
        let asked = range.and_then(asked);
        let answer = crate::proxy::upstream::fetch_streaming(
            &self.client,
            &self.budget,
            admission(cx),
            &url,
            referer.unwrap_or_default(),
            asked.as_deref(),
        )
        .await?;
        let how = Answer::of(&answer);
        match crate::proxy::upstream::read_body_capped(answer, SEGMENT_CAP).await {
            Ok(crate::proxy::upstream::CappedBody::Whole(body)) => Ok((body.to_vec(), how)),
            Ok(crate::proxy::upstream::CappedBody::Oversized) => Err(AniError::ParseFailed {
                detail: "a segment past the dub check's cap".into(),
            }),
            Err(_) => Err(AniError::Network),
        }
    }
}

/// How a request from `cx` waits its turn at the stream's host: a
/// player's turn for one a viewer waits on, a background turn for one
/// nobody does.
fn admission(cx: &Cx) -> crate::proxy::upstream::Admission {
    if cx.class.paced() {
        crate::proxy::upstream::Admission::Background
    } else {
        crate::proxy::upstream::Admission::Player
    }
}

/// `url` as an address, or the failure to read it as one.
fn parsed(url: &str) -> Result<url::Url, AniError> {
    url::Url::parse(url).map_err(|_| AniError::ParseFailed {
        detail: "a stream address the dub check cannot read".into(),
    })
}

#[cfg(test)]
#[path = "files_test.rs"]
mod tests;
