//! The pace the re-measure asks at, and its count of what it asked.
//!
//! One request at a time, each started at least the gap after the one
//! before it ended, whoever it goes to: a source's site, the host its
//! stream is on, or the host of a file the dub check reads. That is
//! the cadence the measurements the trusts rest on were taken at
//! ([`super::GAP`]). A request cut before it ended (its caller stopped
//! waiting) ends there, for the gap.
//!
//! Both seams the app's code asks through are paced: the transport a
//! site's client fetches with ([`PacedFetch`]), which reads its pages,
//! its sources and its playlists, and the files the dub check reads
//! ([`PacedFiles`]). Each request is counted when it is sent.

use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::Duration;

use tokio::time::Instant;

use crate::error::{AniError, Result};
use crate::scraper::fetch::{Fetch, FetchRequest, FetchResponse};
use crate::scraper::hls::ByteRange;
use crate::sources::dub::StreamFiles;
use crate::sources::Cx;

/// One queue of requests, sent one at a time with a gap between them.
#[derive(Debug)]
pub struct Pace {
    gap: Duration,
    /// When the last request ended; held while one is in flight.
    ended: tokio::sync::Mutex<Option<Instant>>,
    sent: AtomicUsize,
}

impl Pace {
    /// A queue with `gap` between the end of one request and the start
    /// of the next.
    #[must_use]
    pub fn new(gap: Duration) -> Arc<Self> {
        Arc::new(Self {
            gap,
            ended: tokio::sync::Mutex::new(None),
            sent: AtomicUsize::new(0),
        })
    }

    /// How many requests were sent.
    #[must_use]
    pub fn sent(&self) -> usize {
        self.sent.load(Ordering::Relaxed)
    }

    /// `request`, sent at its turn.
    async fn turn<T>(&self, request: impl std::future::Future<Output = T>) -> T {
        let mut ended = self.ended.lock().await;
        if let Some(at) = *ended {
            tokio::time::sleep_until(at + self.gap).await;
        }
        self.sent.fetch_add(1, Ordering::Relaxed);
        let stamp = Stamp(&mut ended);
        let answer = request.await;
        drop(stamp);
        answer
    }
}

/// Writes when the request in flight ended, however it ended: an
/// answer, or its caller dropping it.
struct Stamp<'a, 'b>(&'a mut tokio::sync::MutexGuard<'b, Option<Instant>>);

impl Drop for Stamp<'_, '_> {
    fn drop(&mut self) {
        **self.0 = Some(Instant::now());
    }
}

/// A transport whose requests wait their turn on a [`Pace`].
#[derive(Debug, Clone)]
pub struct PacedFetch<F> {
    inner: F,
    pace: Arc<Pace>,
}

impl<F> PacedFetch<F> {
    /// `inner`, paced by `pace`.
    pub const fn new(inner: F, pace: Arc<Pace>) -> Self {
        Self { inner, pace }
    }
}

#[async_trait::async_trait]
impl<F: Fetch> Fetch for PacedFetch<F> {
    async fn fetch(&self, req: &FetchRequest) -> Result<FetchResponse> {
        self.pace.turn(self.inner.fetch(req)).await
    }
}

/// The dub check's reads, each waiting its turn on a [`Pace`].
pub struct PacedFiles {
    inner: Arc<dyn StreamFiles>,
    pace: Arc<Pace>,
}

impl PacedFiles {
    /// `inner`, paced by `pace`.
    #[must_use]
    pub fn new(inner: Arc<dyn StreamFiles>, pace: Arc<Pace>) -> Self {
        Self { inner, pace }
    }
}

#[async_trait::async_trait]
impl StreamFiles for PacedFiles {
    async fn text(
        &self,
        cx: &Cx,
        url: &str,
        referer: Option<&str>,
    ) -> std::result::Result<(String, String), AniError> {
        self.pace.turn(self.inner.text(cx, url, referer)).await
    }

    async fn bytes(
        &self,
        cx: &Cx,
        url: &str,
        referer: Option<&str>,
    ) -> std::result::Result<Vec<u8>, AniError> {
        self.pace.turn(self.inner.bytes(cx, url, referer)).await
    }

    async fn range(
        &self,
        cx: &Cx,
        url: &str,
        referer: Option<&str>,
        range: ByteRange,
    ) -> std::result::Result<Vec<u8>, AniError> {
        self.pace
            .turn(self.inner.range(cx, url, referer, range))
            .await
    }
}

#[cfg(test)]
#[path = "pace_test.rs"]
mod tests;
