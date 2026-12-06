//! What a site's page for an episode says — split from the client so
//! each file stays inside the complexity ratchet's per-file bar.

use super::{page_url, DirectClient};
use crate::error::{AniError, Result};
use crate::scraper::embed_hosts::{decode_embed, media_id};
use crate::scraper::fetch::{Fetch, FetchRequest};

/// What the site's page for an episode says.
enum PageSays {
    /// A player: zokoanime's payload, or megaplay's player element.
    Player,
    /// The site's own card for an address it has nothing at.
    Absent,
    /// Neither: a page the client does not recognise.
    Unknown,
}

impl<F: Fetch> DirectClient<F> {
    /// The page this client's site serves the episode at in `mode`.
    pub(super) fn page(&self, mal: u32, episode: u32, mode: &str) -> Result<String> {
        page_url(&self.base, mal, episode, mode)
    }

    /// What the site's page at `url` says, or the fetch's own failure.
    /// An answered not-found status — 404 or 410 — is the site's
    /// absence, as its card is. The read is bounded by one request's
    /// worth of the walk's per-server budget, so a site that holds its
    /// connection open costs that and no more.
    async fn read(&self, url: &str) -> Result<PageSays> {
        let req = FetchRequest::get(url).header("Referer", self.hosts.referer_for(url));
        let window = crate::scraper::embed_hosts::windows::chain_worth(self.server_budget, 1);
        let fetched = tokio::time::timeout(window, self.hosts.page(&req))
            .await
            .unwrap_or(Err(AniError::Timeout));
        let page = match fetched {
            Ok(page) => page,
            Err(e) if e.is_not_found_shaped() => return Ok(PageSays::Absent),
            Err(e) => return Err(e),
        };
        Ok(
            if decode_embed(&page.body).is_ok() || media_id(&page.body).is_some() {
                PageSays::Player
            } else if self.hosts.is_absence(&page.body) {
                PageSays::Absent
            } else {
                PageSays::Unknown
            },
        )
    }

    /// Whether this site has a player for MyAnimeList entry `mal`'s
    /// episode `episode` in `mode`: one request for the episode's
    /// page. A player page is the episode present; the site's own
    /// card, or a 404 or 410 status, is its absence. A player page
    /// says the site has the episode, not that its stream plays —
    /// that is [`Self::resolve`]'s to say.
    ///
    /// # Errors
    /// Everything that leaves the episode unknown, and is never an
    /// absence a caller would keep: a site that did not answer inside
    /// the page's window ([`AniError::Timeout`]) or at all, a refusal
    /// or a rate limit, and a page that is neither a player nor the
    /// site's card ([`AniError::ParseFailed`]) — which is also what a
    /// mode the site has no address for answers, with nothing asked.
    pub async fn has(&self, mal: u32, episode: u32, mode: &str) -> Result<bool> {
        let url = self.page(mal, episode, mode)?;
        match self.read(&url).await? {
            PageSays::Player => Ok(true),
            PageSays::Absent => Ok(false),
            PageSays::Unknown => Err(self.unread(&url)),
        }
    }
}
