//! What a site's page for an episode says — split from the client so
//! each file stays inside the complexity ratchet's per-file bar.

use super::{page_url, DirectClient};
use crate::error::{AniError, Result};
use crate::scraper::embed_hosts::{decode_embed, media_id};
use crate::scraper::fetch::{Fetch, FetchRequest};

/// What a site's page for an episode says.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum PageSays {
    /// A player: zokoanime's payload, or megaplay's player element.
    Player,
    /// The site's own card for an address it has nothing at.
    Absent,
    /// Neither: a page the client does not recognise.
    Unknown,
}

/// What `page` says, read by its shape in the order the hosts' walk
/// reads a server's page
/// ([`crate::scraper::embed_hosts::HostWalk`]), so the question and
/// the stream agree about one page: a payload that decodes is a
/// player; without the payload marker, a page naming its media is a
/// player, the card `absent` knows is the site's absence, and anything
/// else is unknown.
///
/// # Errors
/// [`AniError::ParseFailed`] for a page that carries the payload
/// marker over a payload the client cannot use: the site changed under
/// the client, which is neither a player nor an absence, whatever card
/// the page also carries.
fn says(page: &str, absent: fn(&str) -> bool) -> Result<PageSays> {
    match decode_embed(page) {
        Ok(_) => return Ok(PageSays::Player),
        Err(AniError::NoResults) => {}
        Err(e) => return Err(e),
    }
    Ok(if media_id(page).is_some() {
        PageSays::Player
    } else if absent(page) {
        PageSays::Absent
    } else {
        PageSays::Unknown
    })
}

impl<F: Fetch> DirectClient<F> {
    /// The page this client's site serves the episode at in `mode`.
    pub(super) fn page(&self, mal: u32, episode: u32, mode: &str) -> Result<String> {
        page_url(&self.base, mal, episode, mode)
    }

    /// What the site's page at `url` says ([`says`]), or the fetch's
    /// own failure. An answered not-found status — 404 or 410 — is the
    /// site's absence, as its card is. The read is given one request's
    /// allowance of the per-server budget and cut off there, so a site
    /// that holds its connection open costs that and no more.
    async fn read(&self, url: &str) -> Result<PageSays> {
        let req = FetchRequest::get(url).header("Referer", self.referer.clone());
        let allowance = crate::scraper::embed_hosts::windows::chain_worth(self.server_budget, 1);
        let fetched = tokio::time::timeout(allowance, self.hosts.page(&req))
            .await
            .unwrap_or(Err(AniError::Timeout));
        match fetched {
            Ok(page) => says(&page.body, self.site.absence_card()),
            Err(e) if e.is_not_found_shaped() => Ok(PageSays::Absent),
            Err(e) => Err(e),
        }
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
    /// absence a caller would keep:
    ///
    /// - [`AniError::Timeout`] when the read was cut off at its
    ///   allowance: the site had not answered, or a gate in front of
    ///   the transport was still holding the request and no site had
    ///   seen it. The failure is the same for both; the transport
    ///   tells them apart afterwards
    ///   ([`Fetch::awaiting_admission`], through
    ///   [`DirectClient::transport`]);
    /// - the transport's own failure for a request nothing answered,
    ///   [`AniError::GateRefused`] when such a gate refused it, and
    ///   the site's refusal, rate limit or server error, by its
    ///   status;
    /// - [`AniError::ParseFailed`] for a page that is neither a player
    ///   nor the site's card, for a payload the client could not use,
    ///   and for a mode the site has no address for, for which nothing
    ///   is asked.
    pub async fn has(&self, mal: u32, episode: u32, mode: &str) -> Result<bool> {
        let url = self.page(mal, episode, mode)?;
        match self.read(&url).await? {
            PageSays::Player => Ok(true),
            PageSays::Absent => Ok(false),
            PageSays::Unknown => Err(self.unread(&url)),
        }
    }
}

#[cfg(test)]
#[path = "pages_prop_test.rs"]
mod prop_tests;
