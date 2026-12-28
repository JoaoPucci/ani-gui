//! The addresses a remembered episode is asked at, in order, until one
//! plays: split from the fetch so each file stays inside the
//! complexity ratchet's per-file bar.

use tokio::time::Instant;

use super::asked::{window, windows_for};
use super::{Remembered, SERVED_KEPT};
use crate::error::AniError;
use crate::scraper::direct::{Stage, Staged};
use crate::scraper::provider::ResolvedStream;

impl Remembered {
    /// The first of `urls` that plays at `quality` by `by`, with every
    /// one asked before it that answered gone. An address no site here
    /// reads is passed over; one cut off at its window ([`window`]) is
    /// stepped over like one that failed, and kept. `after` more
    /// addresses may be asked once these are, and are windowed for
    /// alike: the last of `urls` is then not the last address. The
    /// stream is named for the server `server_of` says its address was
    /// listed under. A stream `wanted` turns down is passed by, as
    /// neither gone nor kept.
    pub(super) async fn tried(
        &self,
        urls: &[String],
        quality: &str,
        (by, after): (Instant, usize),
        server_of: &(dyn Fn(&str) -> Option<String> + Sync),
        wanted: &(dyn Fn(&ResolvedStream) -> bool + Sync),
    ) -> (Option<ResolvedStream>, Vec<String>) {
        let mut gone = Vec::new();
        // Asked as hianime's own play asks the pages its rows name.
        let listed_by = crate::scraper::hianime::page_referer(
            self.state
                .providers
                .origin(crate::scraper::provider::ProviderId::Hianime),
        );
        let read: Vec<_> = urls
            .iter()
            .filter_map(|url| {
                crate::sources::registry::memory::pages_at(&self.state, url).map(|p| (url, p))
            })
            .collect();
        let left = || by.saturating_duration_since(Instant::now());
        let n = read.len() + after;
        let caps = windows_for(n, left());
        for (i, (url, pages)) in read.iter().enumerate() {
            let within = window(&caps, i, n, left());
            let answer = tokio::time::timeout(within, pages.resolve_at(url, quality, &listed_by))
                .await
                .unwrap_or(Err(Staged {
                    stage: Stage::Page,
                    error: AniError::Timeout,
                }));
            match answer {
                Ok(Some(stream)) if !wanted(&stream) => {}
                Ok(Some(mut stream)) => {
                    stream.read_from.server = server_of(url);
                    let mut served = self.served.lock().unwrap_or_else(|e| e.into_inner());
                    served.push_front((stream.url.clone(), (*url).clone()));
                    served.truncate(SERVED_KEPT);
                    return (Some(stream), gone);
                }
                Ok(None) => gone.push((*url).clone()),
                Err(failed) => {
                    tracing::debug!(error = ?failed.error, "hianime memory: an address did not play");
                }
            }
        }
        (None, gone)
    }
}
