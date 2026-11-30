//! What the direct route's hosts say at an episode's pages — split
//! from the client so each file stays inside the complexity
//! ratchet's per-file bar.

use super::{page_url, unpack, DirectClient, LABEL};
use crate::error::{AniError, Result};
use crate::scraper::embed_hosts::walk::weightier;
use crate::scraper::embed_hosts::{decode_embed, media_id};
use crate::scraper::fetch::{Fetch, FetchRequest};

/// What one host's page for an episode says.
enum PageSays {
    /// A player: the payload, or megaplay's player element.
    Player,
    /// The host's own card for an address it has nothing at.
    Absent,
    /// Neither: a page the client does not recognise.
    Unknown,
}

impl<F: Fetch> DirectClient<F> {
    /// The episode's two pages in `mode`, megaplay's first.
    pub(super) fn pages(&self, episode_id: u64, mode: &str) -> Result<[String; 2]> {
        let (mal, episode) = unpack(episode_id);
        Ok([
            page_url(&self.megaplay_base, mal, episode, mode)?,
            page_url(&self.zokoanime_base, mal, episode, mode)?,
        ])
    }

    /// What the host's page at `url` says, or the fetch's own failure.
    /// An answered not-found status — 404 or 410 — is the host's
    /// absence, as its card is. The read is bounded by one request's
    /// worth of the walk's per-server budget, so a host that holds its
    /// connection open costs that and leaves the other host its turn.
    async fn read(&self, url: &str) -> Result<PageSays> {
        let req = FetchRequest::get(url).header("Referer", self.hosts.referer_for(url));
        let bound = crate::scraper::embed_hosts::windows::chain_worth(self.server_budget, 1);
        let fetched = tokio::time::timeout(bound, self.hosts.page(&req))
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

    /// Whether either host has a player for the episode in `mode`:
    /// megaplay's page, and zokoanime's when megaplay's shows no player
    /// — its card, a page it does not recognise, or no answer. Both
    /// answering their absence is the mode's absence; a page neither
    /// card nor player, or a host that did not answer, with no player
    /// on the other, leaves it unknown — the failure, never an absence
    /// the probe would persist.
    pub(super) async fn mode_present(&self, episode_id: u64, mode: &str) -> Result<bool> {
        // The loudest failure the hosts gave, as the stream walk keeps
        // it ([`weightier`]): a rate limit above a block above a page
        // the client cannot read above a dropped connection.
        // Each failure rides with the attempt that met it, so the one
        // kept is reported as observed when it was.
        let mut failure: Option<(AniError, Option<tokio::time::Instant>)> = None;
        for url in self.pages(episode_id, mode)? {
            let failed = match self.read(&url).await {
                Ok(PageSays::Player) => return Ok(true),
                Ok(PageSays::Absent) => continue,
                Ok(PageSays::Unknown) => AniError::ParseFailed {
                    detail: format!(
                        "{LABEL}: a page that is neither a player nor a host's absence at {url}"
                    ),
                },
                Err(AniError::GateRefused) => return Err(AniError::GateRefused),
                Err(e) => e,
            };
            let at = self.hosts.transport().last_attempt_at();
            failure = Some(match failure.take() {
                Some(kept) => weightier(kept, (failed, at)),
                None => (failed, at),
            });
        }
        match failure {
            None => Ok(false),
            Some((e, at)) => {
                self.hosts.keep_attempt(at);
                Err(e)
            }
        }
    }
}
