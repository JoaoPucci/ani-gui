//! megaplay.buzz and zokoanime.video asked for an episode by number:
//! the show's MyAnimeList id, the episode and the audio mode, with no
//! list of shows in between.
//!
//! Both sites answer `/stream/mal/<MAL id>/<episode>/<sub|dub>`
//! ([`page_url`]) with a player page, and each answers an address it
//! has nothing at with a not-found card of its own under a 200 status.
//! Neither has a search or a listing, so neither is a provider
//! ([`crate::scraper::provider::Provider`]): a caller that already
//! knows the show's MyAnimeList id asks a site two things — whether
//! it has the episode ([`DirectClient::has`]) and what the episode
//! resolves to ([`DirectClient::resolve`]).
//!
//! The two are separate sites and one client type: a [`DirectClient`]
//! is built for one [`DirectSite`], asks only that site, with that
//! site's origin as `Referer`, and reads only that site's card as its
//! absence. Which site is asked first, and what follows when one has
//! nothing, is its caller's to decide. The page a site answers is
//! read, and its stream resolved and validated, by the walk of the
//! two hosts' pages ([`crate::scraper::embed_hosts::HostWalk`]), over
//! the one page the client built.

pub mod address;
#[path = "pages.rs"]
mod pages;

use crate::error::{AniError, Result};
use crate::scraper::embed_hosts::servers::ServerEmbed;
use crate::scraper::embed_hosts::{embed_origin, HostWalk, SERVER_ATTEMPT_BUDGET};
use crate::scraper::fetch::Fetch;
use crate::scraper::provider::ResolvedStream;

pub use address::{page_url, MEGAPLAY_BASE, ZOKOANIME_BASE};

/// A site that serves an episode by number.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum DirectSite {
    /// megaplay.buzz.
    Megaplay,
    /// zokoanime.video.
    Zokoanime,
}

impl DirectSite {
    /// The site's name, as its client's log lines and failure details
    /// carry it: the brand, not the domain.
    #[must_use]
    pub const fn name(self) -> &'static str {
        match self {
            Self::Megaplay => "megaplay",
            Self::Zokoanime => "zokoanime",
        }
    }

    /// The site's origin, which its pages are built under
    /// ([`page_url`]).
    #[must_use]
    pub const fn base(self) -> &'static str {
        match self {
            Self::Megaplay => MEGAPLAY_BASE,
            Self::Zokoanime => ZOKOANIME_BASE,
        }
    }

    /// The card the site answers, under a 200 status, for an address
    /// it has nothing at. Each site has its own, and a client reads
    /// its own site's alone.
    fn absence_card(self) -> fn(&str) -> bool {
        match self {
            Self::Megaplay => crate::scraper::embed_hosts::megaplay::is_error_card,
            Self::Zokoanime => crate::scraper::embed_hosts::is_not_found_page,
        }
    }
}

/// One site's client. See the module docs.
pub struct DirectClient<F> {
    hosts: HostWalk<F>,
    site: DirectSite,
    /// The origin the site's pages are built under, with no trailing
    /// slash: the site's own, or a stand-in's.
    base: String,
    /// The `Referer` the site's pages are asked with: the origin they
    /// are built under, as a browser sends it. No site sent the viewer
    /// here, so each page is asked as its own site's.
    referer: String,
    /// The walk's per-server budget, a request's worth of which bounds
    /// the page read of [`Self::has`].
    server_budget: std::time::Duration,
}

impl<F: Fetch> DirectClient<F> {
    /// A client for `site`, at the site's own origin.
    pub fn new(fetch: F, site: DirectSite) -> Self {
        Self::at(fetch, site, site.base())
    }

    /// A client for `site` at `base` in place of the site's origin — a
    /// stand-in origin, as tests use.
    pub fn at(fetch: F, site: DirectSite, base: &str) -> Self {
        let referer = embed_origin(base).unwrap_or_default();
        Self {
            hosts: HostWalk::new(fetch, site.name(), referer.clone(), SERVER_ATTEMPT_BUDGET)
                // The site's own card is the absence it says, since
                // the client builds every address itself.
                .reading_absence_as(site.absence_card()),
            site,
            base: base.trim_end_matches('/').to_string(),
            referer,
            server_budget: SERVER_ATTEMPT_BUDGET,
        }
    }

    /// Replace the per-server budget — the stalled-site tests' seam.
    #[cfg(test)]
    pub(crate) fn with_server_budget(mut self, budget: std::time::Duration) -> Self {
        self.hosts.set_server_budget(budget);
        self.server_budget = budget;
        self
    }

    /// The site this client asks.
    pub fn site(&self) -> DirectSite {
        self.site
    }

    /// The transport this client fetches through.
    pub fn transport(&self) -> &F {
        self.hosts.transport()
    }

    /// The stream MyAnimeList entry `mal`'s episode `episode` plays in
    /// `mode` at `quality` on this site, or `None` when the site
    /// answered that it has nothing there: its own card, or a 404 or
    /// 410 status from the page or from a later request of the chain.
    ///
    /// The site's page is walked as the episode's one server
    /// ([`HostWalk::walk`]): the page read by its shape, the master it
    /// names fetched and required to be a playlist, the quality chosen
    /// from it. One server has no other to hold time back for, so the
    /// walk gives it no window of its own: the chain is bounded by the
    /// transport's wait on each request and by whatever its caller
    /// bounds the call with.
    ///
    /// # Errors
    /// Everything that is not the stream or the site's absence, and so
    /// leaves the episode unknown: a site that did not answer or
    /// refused, a rate limit, and a page, sources answer or playlist
    /// the client could not use — named for where the chain stood
    /// ([`AniError::StreamServerFailed`]) when it is the stream server
    /// not serving. [`AniError::ParseFailed`] for a mode the site has
    /// no address for.
    pub async fn resolve(
        &self,
        mal: u32,
        episode: u32,
        mode: &str,
        quality: &str,
    ) -> Result<Option<ResolvedStream>> {
        let url = self.page(mal, episode, mode)?;
        let server = ServerEmbed {
            mode: mode.to_string(),
            name: self.site.name().to_string(),
            embed_url: url.clone(),
        };
        match self.hosts.walk(vec![server], mode, quality, None).await {
            Ok(stream) => Ok(Some(stream)),
            Err(e) if e.is_not_found_shaped() => Ok(None),
            // The walk steps over a page of no shape from a host it
            // does not name as one it reads, and ends with nothing
            // found. The client built that address: nothing found at
            // it is a page the client could not read, never the
            // site's absence.
            Err(AniError::NoResults) => Err(self.unread(&url)),
            Err(e) => Err(e),
        }
    }

    /// The failure for a page at `url` that is neither a player nor
    /// the site's card.
    fn unread(&self, url: &str) -> AniError {
        AniError::ParseFailed {
            detail: format!(
                "{}: a page that is neither a player nor the site's absence at {url}",
                self.site.name()
            ),
        }
    }
}

#[cfg(test)]
#[path = "direct_test.rs"]
mod tests;
