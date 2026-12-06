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
//! nothing, is its caller's to decide.
//!
//! A site's page is read by its shape, and the stream it names is
//! resolved and validated, by the steps the walk of an episode's
//! servers takes for one server
//! ([`crate::scraper::embed_hosts::HostWalk`]). The walk itself is not
//! run: it orders several servers, gives each a window and folds their
//! failures into one verdict, and a client with one page has none of
//! that to do. Its failures are handed to the caller as they are.
//!
//! The transport follows redirects, and an answer is read as the
//! site's whichever host ended up serving it: a page megaplay serves
//! from one of its mirrors is megaplay's, and so is a not-found from a
//! host a redirect led to. Nothing here holds a request to the site's
//! own host.

pub mod address;
mod pages;

use crate::error::{AniError, Result};
use crate::scraper::embed_hosts::{embed_origin, HostWalk, SERVER_ATTEMPT_BUDGET};
use crate::scraper::fetch::Fetch;
use crate::scraper::provider::ResolvedStream;

pub use address::{page_url, MEGAPLAY_BASE, ZOKOANIME_BASE};
use pages::PageSays;

/// A site that serves an episode by number.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum DirectSite {
    /// megaplay.buzz.
    Megaplay,
    /// zokoanime.video.
    Zokoanime,
}

impl DirectSite {
    /// The site's name, as its client's failure details carry it: the
    /// brand, not the domain.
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
    /// The per-server budget of the hosts' walk. One request's
    /// allowance of it is what the page read of [`Self::has`] is given.
    server_budget: std::time::Duration,
}

impl<F: Fetch> DirectClient<F> {
    /// A client for `site`, at the site's own origin.
    pub fn new(fetch: F, site: DirectSite) -> Self {
        Self::at(fetch, site, site.base())
    }

    /// A client for `site` at `base` in place of the site's origin: a
    /// stand-in for the site, such as a local origin a test serves.
    /// `base` is an http(s) origin, with or without a trailing slash.
    /// Anything else is a caller's mistake the client does not catch:
    /// a base that is no http(s) URL is asked with an empty `Referer`,
    /// and megaplay's sources are asked under the origin alone, so a
    /// base with a path of its own serves megaplay's page and not its
    /// sources.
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
    /// `mode` at `quality` on this site, or `None` when the site's page
    /// said it has nothing at the address: its own card, or a 404 or
    /// 410 status. `None` is exactly what [`Self::has`] answers `false`
    /// for, read from the same page by the same reading, so the two
    /// never disagree about one page. The card is the same whether the
    /// site does not carry the show, has no such episode, or has it in
    /// the other audio mode only: the answer does not say which.
    ///
    /// A player page's stream is then resolved and validated by the
    /// steps the hosts' walk takes for one server ([`HostWalk`]): on a
    /// page that names megaplay's media, the sources are asked under
    /// the origin that served the page; the master is fetched, with
    /// that origin as its referer, and must be a playlist; and the
    /// quality is chosen from it. That is up to four requests — the
    /// page, the sources when the page is of megaplay's shape, the
    /// master, and the rendition when the quality picks one. Nothing
    /// here limits how long they take together: each is held to the
    /// transport's own wait, and the call to whatever its caller wraps
    /// it in.
    ///
    /// # Errors
    /// Everything that is not the stream or the page's absence, each
    /// as the failure it was, so a caller can tell a site it could not
    /// reach from a page it could not read. Which request met the
    /// failure — the site's or its CDN's — is not said:
    ///
    /// - the transport's own failure for a request nothing answered,
    ///   and [`AniError::GateRefused`] when a gate in front of the
    ///   transport refused one;
    /// - [`AniError::Upstream`] with the status of a refusal, a rate
    ///   limit or a server error; with 403 for a challenge page under
    ///   a not-found status, which is no absence; and with 404 or 410
    ///   when megaplay's sources endpoint or the master's CDN answered
    ///   that after a player page — the stream not being served, which
    ///   is not the site saying it has nothing at the address;
    /// - [`AniError::ParseFailed`] for a page that is neither a player
    ///   nor the site's card, a payload or sources answer the client
    ///   could not use, a master that is not a playlist, and a mode
    ///   the site has no address for, for which nothing is asked.
    pub async fn resolve(
        &self,
        mal: u32,
        episode: u32,
        mode: &str,
        quality: &str,
    ) -> Result<Option<ResolvedStream>> {
        let url = self.page(mal, episode, mode)?;
        let Some(page) = self.fetched(&url).await? else {
            return Ok(None);
        };
        match pages::says(&page.body, self.site.absence_card())? {
            PageSays::Player => {}
            PageSays::Absent => return Ok(None),
            PageSays::Unknown => return Err(self.unread(&url)),
        }
        // A player page, so the reading below finds the payload or the
        // media it has already been seen to carry: a not-found from
        // here on is the sources endpoint's or the CDN's, and a
        // failure.
        let payload = self.hosts.read_page(&page.url, &page.body).await?;
        self.hosts
            .resolved(&page.url, payload, quality)
            .await
            .map(Some)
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
