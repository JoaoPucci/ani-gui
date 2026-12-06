//! The direct route: the video hosts behind hianime's lists, asked for
//! an episode by the show's MyAnimeList id, with no catalogue of their
//! own in between.
//!
//! megaplay.buzz and zokoanime.video both answer
//! `/stream/mal/<MAL id>/<episode>/<sub|dub>` — the same pages
//! hianime's server lists point at — and each answers an address it
//! has nothing at with a not-found card of its own under a 200 status.
//! There is no search and no listing, and the client is no provider:
//! it is asked for an episode by the MyAnimeList entry and episode it
//! streams as. An episode's two pages are walked as its servers,
//! megaplay's first, by the walk of the embed hosts
//! ([`crate::scraper::embed_hosts::HostWalk`]).

pub mod address;
#[path = "pages.rs"]
mod pages;

use crate::error::Result;
use crate::scraper::embed_hosts::servers::ServerEmbed;
use crate::scraper::embed_hosts::HostWalk;
use crate::scraper::fetch::Fetch;
use crate::scraper::provider::ResolvedStream;

pub use address::{pack, page_url, unpack, MEGAPLAY_BASE, ZOKOANIME_BASE};

/// The label the direct route's walk names it by in its log lines and
/// failure details.
const LABEL: &str = "megaplay";

/// The direct route's client. See the module docs.
pub struct DirectClient<F> {
    hosts: HostWalk<F>,
    /// The walk's per-server budget, which bounds a mode question's
    /// page reads too ([`Self::mode_present`]).
    server_budget: std::time::Duration,
    megaplay_base: String,
    zokoanime_base: String,
}

impl<F: Fetch> DirectClient<F> {
    /// A client against the hosts themselves.
    pub fn new(fetch: F) -> Self {
        Self::with_bases(fetch, MEGAPLAY_BASE, ZOKOANIME_BASE)
    }

    /// A client against `megaplay` and `zokoanime` in place of the
    /// hosts — stub origins in tests.
    pub fn with_bases(fetch: F, megaplay: &str, zokoanime: &str) -> Self {
        Self {
            hosts: HostWalk::new(
                fetch,
                LABEL,
                String::new(),
                crate::scraper::embed_hosts::SERVER_ATTEMPT_BUDGET,
            )
            // No site sent the viewer here: each page is asked as its
            // own host's, and megaplay's error card is the absence it
            // says, since the client builds every address itself.
            .referring_from_each_page()
            .reading_megaplay_card(),
            server_budget: crate::scraper::embed_hosts::SERVER_ATTEMPT_BUDGET,
            megaplay_base: megaplay.trim_end_matches('/').to_string(),
            zokoanime_base: zokoanime.trim_end_matches('/').to_string(),
        }
    }

    /// Replace the per-server budget — the stalled-host tests' seam.
    #[cfg(test)]
    pub(crate) fn with_server_budget(mut self, budget: std::time::Duration) -> Self {
        self.hosts.set_server_budget(budget);
        self.server_budget = budget;
        self
    }

    /// The transport this client fetches through.
    pub fn transport(&self) -> &F {
        self.hosts.transport()
    }

    /// Whether either host has a player for the episode in `mode`
    /// ([`Self::mode_present`]).
    ///
    /// # Errors
    /// The loudest failure the hosts gave when neither showed a player
    /// and they did not both answer their absence.
    pub async fn has_mode(&self, episode_id: u64, mode: &str) -> Result<bool> {
        self.mode_present(episode_id, mode).await
    }

    /// The episode's two pages walked as its servers, megaplay's first
    /// ([`HostWalk::walk`]).
    ///
    /// # Errors
    /// The walk's verdict: both hosts answering their absence is a 404,
    /// the episode's absence.
    pub async fn stream_for(
        &self,
        episode_id: u64,
        mode: &str,
        quality: &str,
    ) -> Result<ResolvedStream> {
        let servers = self
            .pages(episode_id, mode)?
            .into_iter()
            .zip(["megaplay", "zokoanime"])
            .map(|(embed_url, name)| ServerEmbed {
                mode: mode.to_string(),
                name: name.to_string(),
                embed_url,
            })
            .collect();
        self.hosts.walk(servers, mode, quality, None).await
    }

    /// The attempt that met the client's last failure, as the walk
    /// keeps it ([`HostWalk::last_attempt_at`]).
    pub fn last_attempt_at(&self) -> Option<tokio::time::Instant> {
        self.hosts.last_attempt_at()
    }
}

#[cfg(test)]
#[path = "direct_test.rs"]
mod tests;
