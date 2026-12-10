//! What a site's page for an episode says — split from the client so
//! each file stays inside the complexity ratchet's per-file bar.

use super::{page_url, DirectClient};
use crate::error::{AniError, Result};
use crate::scraper::embed_hosts::walk::Page;
use crate::scraper::embed_hosts::{decode_embed, media_id};
use crate::scraper::fetch::{Fetch, FetchRequest, FetchResponse};
use crate::scraper::provider::is_cloudflare_interstitial;

/// What a site's page for an episode says.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum PageSays {
    /// A player: zokoanime's payload, or megaplay's player element
    /// naming its media.
    Player,
    /// The site's own not-found card, or an answered 404 or 410
    /// status.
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
pub(super) fn says(page: &str, absent: fn(&str) -> bool) -> Result<PageSays> {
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

/// Refuses a challenge page answered under a 404 or 410 status. A
/// challenge is in front of the site and says nothing of the address;
/// under either status it would read as the site having nothing
/// there, and an absence is an answer a caller keeps. Any other
/// answer passes: a challenge under another status is refused by the
/// fetch itself, with that status when it is an error one and with
/// 403 otherwise.
///
/// # Errors
/// [`AniError::Upstream`] with 403 for such a page.
fn no_challenge_as_absence(answer: &FetchResponse) -> Result<()> {
    if matches!(answer.status, 404 | 410) && is_cloudflare_interstitial(&answer.body) {
        return Err(AniError::Upstream { status: 403 });
    }
    Ok(())
}

impl<F: Fetch> DirectClient<F> {
    /// The page this client's site serves the episode at in `mode`.
    pub(super) fn page(&self, mal: u32, episode: u32, mode: &str) -> Result<String> {
        page_url(&self.base, mal, episode, mode)
    }

    /// The site's page at `url`, asked with `referer` as `Referer` —
    /// the site's own origin for its numbered pages — or `None` when
    /// the request was answered with a 404 or 410 status — the site's
    /// absence, as its card is. Every other failure of the fetch is
    /// handed on, a challenge page under either of those statuses
    /// among them ([`no_challenge_as_absence`]).
    pub(super) async fn fetched(&self, url: &str, referer: &str) -> Result<Option<Page>> {
        let req = FetchRequest::get(url).header("Referer", referer.to_owned());
        let checked = |answer: &FetchResponse| {
            no_challenge_as_absence(answer)?;
            if matches!(answer.status, 404 | 410) && !self.own(&answer.url) {
                return Err(self.foreign(&answer.url));
            }
            Ok(())
        };
        match self.hosts.page_checked(&req, checked).await {
            Ok(page) => Ok(Some(page)),
            Err(e) if e.is_not_found_shaped() => Ok(None),
            Err(e) => Err(e),
        }
    }

    /// What the site's page at `url` says ([`says`]), an answered
    /// not-found status being its absence ([`Self::fetched`]). The
    /// read is given one request's allowance of the per-server budget
    /// and cut off there, so a site that holds its connection open
    /// costs that and no more.
    async fn read(&self, url: &str) -> Result<PageSays> {
        let allowance = crate::scraper::embed_hosts::windows::chain_worth(self.server_budget, 1);
        let fetched = tokio::time::timeout(allowance, self.fetched(url, &self.referer))
            .await
            .unwrap_or(Err(AniError::Timeout))?;
        match fetched {
            Some(page) => self.said(&page),
            None => Ok(PageSays::Absent),
        }
    }

    /// What `page` says as this site's word ([`says`]): its card,
    /// answered by a host other than the site's own, is no absence of
    /// the site's but a page that is not the one asked for.
    ///
    /// # Errors
    /// As [`says`], and [`AniError::ParseFailed`] for such a card.
    pub(super) fn said(&self, page: &Page) -> Result<PageSays> {
        let says = says(&page.body, self.site.absence_card())?;
        if says == PageSays::Absent && !self.own(&page.url) {
            return Err(self.foreign(&page.url));
        }
        Ok(says)
    }

    /// How long `stream` plays, in seconds, read from its playlist
    /// through the hosts' walk ([`crate::scraper::hls::measured`]): a
    /// request or two to whatever serves it, with its referer. `None`
    /// when it cannot be read.
    pub async fn measured(&self, stream: &crate::scraper::provider::ResolvedStream) -> Option<f64> {
        crate::scraper::hls::measured(&self.hosts, &stream.url, stream.referer.as_deref())
            .await
            .ok()
            .flatten()
    }

    /// Whether this site has a player for MyAnimeList entry `mal`'s
    /// episode `episode` in `mode`: one request for the episode's
    /// page. A player page is the episode present; the site's own
    /// card, or a 404 or 410 status, is its absence, which does not
    /// say whether it is the show, the episode or the audio mode the
    /// site lacks. A player page says the site has the episode, not
    /// that its stream plays — that is [`Self::resolve`]'s to say.
    ///
    /// # Errors
    /// Everything that leaves the episode unknown, and is never an
    /// absence a caller would keep:
    ///
    /// - [`AniError::Timeout`] when the read was cut off at its
    ///   allowance: the site had not answered, or a gate in front of
    ///   the transport was still holding the request and no site had
    ///   seen it. The failure is the same for both; the transport
    ///   tells them apart ([`Fetch::awaiting_admission`], through
    ///   [`DirectClient::transport`]) until the next request is made
    ///   through it, so a caller that asks one question at a time
    ///   reads it straight after;
    /// - the transport's own failure for a request nothing answered,
    ///   [`AniError::GateRefused`] when such a gate refused it, and
    ///   [`AniError::Upstream`] with the status of the site's refusal,
    ///   rate limit or server error — and with 403 for a challenge
    ///   page under a status that is no error, or under a not-found
    ///   status, which is no absence;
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
