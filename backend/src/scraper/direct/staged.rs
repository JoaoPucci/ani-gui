//! A resolve in its two steps, the site's own pages and then the
//! stream a player page named, and the cut at a play's deadline told
//! at the step it came in ([`Stage`]).

use super::pages::PageSays;
use super::{DirectClient, Stage, Staged};
use crate::error::AniError;
use crate::scraper::fetch::Fetch;
use crate::scraper::provider::ResolvedStream;

/// A player page a site served: the page's address, as the host that
/// served it, and what it carries.
pub(super) struct Player {
    served_by: String,
    payload: crate::scraper::embed_hosts::EmbedPayload,
}

impl<F: Fetch> DirectClient<F> {
    /// What the site's own pages say of the episode: the player page
    /// and what it carries, or `None` for the site's absence. Every
    /// failure is at [`Stage::Page`].
    pub(super) async fn player(
        &self,
        mal: u32,
        episode: u32,
        mode: &str,
    ) -> std::result::Result<Option<Player>, Staged> {
        let url = self.page(mal, episode, mode).map_err(|error| Staged {
            stage: Stage::Page,
            error,
        })?;
        self.player_at(&url, &self.referer).await
    }

    /// What the site's page at `url`, asked with `referer` as `Referer`,
    /// says: the player page and what it carries, or `None` for the
    /// site's absence. Every failure is at [`Stage::Page`].
    pub(super) async fn player_at(
        &self,
        url: &str,
        referer: &str,
    ) -> std::result::Result<Option<Player>, Staged> {
        let at_page = |error| Staged {
            stage: Stage::Page,
            error,
        };
        let Some(page) = self.fetched(url, referer).await.map_err(at_page)? else {
            return Ok(None);
        };
        match self.said(&page).map_err(at_page)? {
            PageSays::Player => {}
            PageSays::Absent => return Ok(None),
            PageSays::Unknown => return Err(at_page(self.unread(url))),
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
    pub(super) async fn streamed(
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

    /// [`Self::streamed`], for a page the site was asked by number: a
    /// stream from the site's own page, or a mirror's, names no host,
    /// so only another site's page a redirect landed on is named.
    pub(super) async fn streamed_by_number(
        &self,
        player: Player,
        quality: &str,
    ) -> std::result::Result<ResolvedStream, Staged> {
        let own = self.own(&player.served_by);
        let mut stream = self.streamed(player, quality).await?;
        if own {
            stream.read_from.host = None;
        }
        Ok(stream)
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
        tokio::time::timeout_at(by, self.streamed_by_number(player, quality))
            .await
            .unwrap_or_else(|_| Err(cut(Stage::Stream)))
            .map(Some)
    }
}
