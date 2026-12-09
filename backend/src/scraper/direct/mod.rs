//! megaplay.buzz and zokoanime.video asked for an episode by number:
//! the show's MyAnimeList id, the episode and the audio mode, with no
//! list of shows in between.
//!
//! Both sites answer `/stream/mal/<MAL id>/<episode>/<sub|dub>`
//! ([`page_url`]) with a player page, and each has a not-found card of
//! its own, served under a 200 status. megaplay's is recorded for an
//! episode past a show's last, zokoanime's for the only episode of an
//! entry it had nothing for. What megaplay answers for a show it does
//! not carry at all is not recorded.
//!
//! Neither has a search or a listing, so neither is a provider
//! ([`crate::scraper::provider::Provider`]): a caller that already
//! knows the show's MyAnimeList id asks a site two things — whether
//! it has the episode ([`DirectClient::has`]) and what the episode
//! resolves to ([`DirectClient::resolve`]).
//!
//! The two are separate sites and one client type: a [`DirectClient`]
//! is built for one [`DirectSite`]. Of the two sites' addresses it
//! asks for that site's alone, with that site's origin as `Referer`,
//! and of the two cards it reads that site's alone. Which site is
//! asked first, and what follows when one has nothing, is its caller's
//! to decide.
//!
//! A site's page is read by its shape, and the stream it names is
//! resolved and validated, by the steps the walk of an episode's
//! servers takes for one server
//! ([`crate::scraper::embed_hosts::HostWalk`]). The walk itself is not
//! run: it orders several servers, gives all but one a window and
//! folds their failures into one verdict, and a client with one page
//! has none of that to do. Its failures are handed to the caller as they are.
//!
//! The transport follows redirects, and a player page is read
//! whichever host ended up serving it: a page megaplay serves from one
//! of its numbered mirrors is megaplay's, and its stream is asked under
//! the mirror's origin. A "no" is the site's only from its own host,
//! a megaplay mirror counting as megaplay's: a card or a not-found
//! from any other host a redirect led to is a page that is not the
//! one asked for, and never an absence a caller would keep. Nothing
//! here holds a request to the site's own host.

pub mod address;
mod own_host;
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

    /// The reader of the site's not-found card (see the module docs
    /// for what each card is recorded for). Each site has its own, and
    /// a client reads its own site's alone.
    fn absence_card(self) -> fn(&str) -> bool {
        match self {
            Self::Megaplay => crate::scraper::embed_hosts::megaplay::is_error_card,
            Self::Zokoanime => crate::scraper::embed_hosts::is_not_found_page,
        }
    }
}

/// Where a resolve failed.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Stage {
    /// At the site's own pages: the player page, and megaplay's
    /// sources endpoint on the host that served it.
    Page,
    /// At the stream a player page named: its master or rendition, on
    /// whatever host serves the stream. The site answered.
    Stream,
}

/// A player page a site served: the page's address, as the host that
/// served it, and what it carries.
struct Player {
    served_by: String,
    payload: crate::scraper::embed_hosts::EmbedPayload,
}

/// A resolve's failure, with the stage it came from.
#[derive(Debug)]
pub struct Staged {
    /// Where it failed.
    pub stage: Stage,
    /// The failure, as [`DirectClient::resolve`] gives it.
    pub error: AniError,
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
    /// The client does not check that it is one.
    pub fn at(fetch: F, site: DirectSite, base: &str) -> Self {
        let referer = embed_origin(base).unwrap_or_default();
        Self {
            hosts: HostWalk::new(fetch, site.name(), referer.clone(), SERVER_ATTEMPT_BUDGET),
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
    /// 410 status. A page read as `None` here is one [`Self::has`]
    /// reads as `false`, by the same request and the same reading, so
    /// the two never disagree about a page both read; `has` alone
    /// gives up on a page that is slow to arrive. An absence does not
    /// say whether it is the show, the episode or the audio mode the
    /// site lacks (the module docs say what each card is recorded
    /// for).
    ///
    /// A player page's stream is then resolved and validated by the
    /// steps the hosts' walk takes for one server ([`HostWalk`]): on a
    /// page that names megaplay's media, the sources are asked under
    /// the origin that served the page; the master is fetched, with
    /// that origin as its referer, and must be a playlist; and the
    /// quality is chosen from it. That is up to four requests — the
    /// page, the sources when the page is of megaplay's shape, the
    /// master, and the rendition when the quality picks one. A
    /// rendition that is not served, a 404 or 410 among the answers
    /// that count as that, keeps the master as the stream. Nothing
    /// here limits how long they take together: each is held to the
    /// transport's own wait, and the call to whatever its caller wraps
    /// it in.
    ///
    /// # Errors
    /// Everything that is not the stream or the page's absence, each
    /// as the failure it was, so a caller can tell a site it could not
    /// reach from a page it could not read:
    ///
    /// - the transport's own failure for a request nothing answered,
    ///   and [`AniError::GateRefused`] when a gate in front of the
    ///   transport refused one;
    /// - [`AniError::Upstream`] with the status of a refusal, a rate
    ///   limit or a server error; with 403 for a challenge page under
    ///   a status that is no error, and for one answered for the
    ///   site's page under a not-found status, which is no absence;
    ///   and with 404 or 410 when megaplay's sources endpoint or the
    ///   master answered that after a player page — the stream not
    ///   being served, which is not the site saying it has nothing at
    ///   the address;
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
        self.resolve_staged(mal, episode, mode, quality)
            .await
            .map_err(|failed| failed.error)
    }

    /// [`Self::resolve`], with the stage a failure came from: the
    /// site's own pages, or the stream a player page named. Only the
    /// first says anything of whether the site answers.
    ///
    /// # Errors
    /// As [`Self::resolve`], each with its [`Stage`].
    pub async fn resolve_staged(
        &self,
        mal: u32,
        episode: u32,
        mode: &str,
        quality: &str,
    ) -> std::result::Result<Option<ResolvedStream>, Staged> {
        let Some(player) = self.player(mal, episode, mode).await? else {
            return Ok(None);
        };
        self.streamed(player, quality).await.map(Some)
    }

    /// What the site's own pages say of the episode: the player page
    /// and what it carries, or `None` for the site's absence. Every
    /// failure is at [`Stage::Page`].
    async fn player(
        &self,
        mal: u32,
        episode: u32,
        mode: &str,
    ) -> std::result::Result<Option<Player>, Staged> {
        let at_page = |error| Staged {
            stage: Stage::Page,
            error,
        };
        let url = self.page(mal, episode, mode).map_err(at_page)?;
        let Some(page) = self.fetched(&url).await.map_err(at_page)? else {
            return Ok(None);
        };
        match self.said(&page).map_err(at_page)? {
            PageSays::Player => {}
            PageSays::Absent => return Ok(None),
            PageSays::Unknown => return Err(at_page(self.unread(&url))),
        }
        // A player page, so the reading below finds the payload or the
        // media it has already been seen to carry: a not-found from
        // the sources endpoint or for the master is a failure.
        let payload = self
            .hosts
            .read_page(&page.url, &page.body)
            .await
            .map_err(at_page)?;
        Ok(Some(Player {
            served_by: page.url,
            payload,
        }))
    }

    /// The stream `player` names, resolved and validated. Every
    /// failure is at [`Stage::Stream`]: the site has answered.
    async fn streamed(
        &self,
        player: Player,
        quality: &str,
    ) -> std::result::Result<ResolvedStream, Staged> {
        self.hosts
            .resolved(&player.served_by, player.payload, quality)
            .await
            .map_err(|error| Staged {
                stage: Stage::Stream,
                error,
            })
    }

    /// [`Self::resolve_staged`], cut at `by`: a cut is
    /// [`AniError::Timeout`] at the stage it came in, the site's pages
    /// while they are read and the stream once a player page named
    /// one. A CDN holding the stream past `by` says nothing of whether
    /// the site answers.
    ///
    /// # Errors
    /// As [`Self::resolve_staged`], and the cut.
    pub async fn resolve_staged_by(
        &self,
        mal: u32,
        episode: u32,
        mode: &str,
        quality: &str,
        by: tokio::time::Instant,
    ) -> std::result::Result<Option<ResolvedStream>, Staged> {
        let cut = |stage| Staged {
            stage,
            error: AniError::Timeout,
        };
        let player = tokio::time::timeout_at(by, self.player(mal, episode, mode))
            .await
            .unwrap_or_else(|_| Err(cut(Stage::Page)))?;
        let Some(player) = player else {
            return Ok(None);
        };
        tokio::time::timeout_at(by, self.streamed(player, quality))
            .await
            .unwrap_or_else(|_| Err(cut(Stage::Stream)))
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
