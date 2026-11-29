//! The direct route: the video hosts behind hianime's lists, asked for
//! an episode by the show's MyAnimeList id, with no catalogue of their
//! own in between.
//!
//! megaplay.buzz and zokoanime.video both answer
//! `/stream/mal/<MAL id>/<episode>/<sub|dub>` — the same pages
//! hianime's server lists point at — and each answers an address it
//! has nothing at with a not-found card of its own under a 200 status.
//! There is no search and no listing: the client is built for one show,
//! whose listing the caller has already worked out from Kitsu's episodes
//! and the MyAnimeList entry and episode each lands on
//! ([`DirectShow`]), and it answers the walk's pick with that show
//! ([`Provider::identified`]). An episode's two pages are walked as its
//! servers, megaplay's first, by the shared walk of the embed hosts
//! ([`crate::scraper::embed_hosts::HostWalk`]).

pub mod address;

use crate::error::{AniError, Result};
use crate::scraper::embed_hosts::servers::ServerEmbed;
use crate::scraper::embed_hosts::{decode_embed, media_id, HostWalk};
use crate::scraper::fetch::{Fetch, FetchRequest};
use crate::scraper::provider::{
    BrowseHit, EntryPage, EpisodeRef, Provider, ProviderId, ResolvedStream, StreamSource,
};

pub use address::{pack, page_url, unpack, MEGAPLAY_BASE, ZOKOANIME_BASE};

/// The label the direct route's walk names it by in its log lines and
/// failure details: the provider's own.
const LABEL: &str = "megaplay";

/// The show a direct client is built for: the Kitsu entry it plays as
/// — the id its show key carries — the title it is shown under, and
/// its episodes, each row numbered as Kitsu numbers it and carrying, as
/// its id, the MyAnimeList entry and episode it streams as ([`pack`]).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DirectShow {
    /// The Kitsu entry's id.
    pub kitsu_id: String,
    /// The title the show is shown under.
    pub title: String,
    /// The episodes, in Kitsu's numbering.
    pub listing: Vec<EpisodeRef>,
}

/// What one host's page for an episode says.
enum PageSays {
    /// A player: the payload, or megaplay's player element.
    Player,
    /// The host's own card for an address it has nothing at.
    Absent,
    /// Neither: a page the client does not recognise.
    Unknown,
}

/// The direct route's client. See the module docs.
pub struct DirectClient<F> {
    hosts: HostWalk<F>,
    show: DirectShow,
    megaplay_base: String,
    zokoanime_base: String,
}

impl<F: Fetch> DirectClient<F> {
    /// A client for `show` against the hosts themselves.
    pub fn new(fetch: F, show: DirectShow) -> Self {
        Self::with_bases(fetch, show, MEGAPLAY_BASE, ZOKOANIME_BASE)
    }

    /// A client for `show` against `megaplay` and `zokoanime` in place
    /// of the hosts — stub origins in tests.
    pub fn with_bases(fetch: F, show: DirectShow, megaplay: &str, zokoanime: &str) -> Self {
        Self {
            hosts: HostWalk::new(
                fetch,
                LABEL,
                String::new(),
                crate::scraper::hianime::SERVER_ATTEMPT_BUDGET,
            )
            // No site sent the viewer here: each page is asked as its
            // own host's, and megaplay's error card is the absence it
            // says, since the client builds every address itself.
            .referring_from_each_page()
            .reading_megaplay_card(),
            show,
            megaplay_base: megaplay.trim_end_matches('/').to_string(),
            zokoanime_base: zokoanime.trim_end_matches('/').to_string(),
        }
    }

    /// The transport this client fetches through.
    pub fn transport(&self) -> &F {
        self.hosts.transport()
    }

    /// The episode's two pages in `mode`, megaplay's first.
    fn pages(&self, episode_id: u64, mode: &str) -> Result<[String; 2]> {
        let (mal, episode) = unpack(episode_id);
        Ok([
            page_url(&self.megaplay_base, mal, episode, mode)?,
            page_url(&self.zokoanime_base, mal, episode, mode)?,
        ])
    }

    /// What the host's page at `url` says, or the fetch's own failure.
    /// An answered 404 status is the host's absence, as its card is.
    async fn read(&self, url: &str) -> Result<PageSays> {
        let req = FetchRequest::get(url).header("Referer", self.hosts.referer_for(url));
        let page = match self.hosts.page(&req).await {
            Ok(page) => page,
            Err(AniError::Upstream { status: 404 }) => return Ok(PageSays::Absent),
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
}

#[async_trait::async_trait]
impl<F: Fetch> Provider for DirectClient<F> {
    fn id(&self) -> ProviderId {
        ProviderId::Megaplay
    }

    fn identified(&self) -> Option<(BrowseHit, Vec<EpisodeRef>)> {
        Some((
            BrowseHit {
                slug: self.show.kitsu_id.clone(),
                title: self.show.title.clone(),
                kind: None,
                jname: None,
            },
            self.show.listing.clone(),
        ))
    }

    /// No catalogue to search: the show is the one the client was
    /// built for ([`Self::identified`]), and a title finds nothing.
    async fn search(&self, _query: &str) -> Result<Vec<BrowseHit>> {
        Ok(Vec::new())
    }

    /// The listing of the show the client was built for; any other
    /// slug is no show of this client's.
    async fn episodes(&self, slug: &str) -> Result<Vec<EpisodeRef>> {
        if slug == self.show.kitsu_id {
            Ok(self.show.listing.clone())
        } else {
            Err(AniError::Upstream { status: 404 })
        }
    }

    /// Whether either host has a player for the episode in `mode`: one
    /// page, or two when megaplay has nothing there. Both answering
    /// their absence is the mode's absence; a page neither card nor
    /// player, or a host that did not answer, leaves it unknown — the
    /// failure, never an absence the probe would persist.
    async fn has_mode(&self, episode_id: u64, mode: &str) -> Result<bool> {
        let mut failure = None;
        for url in self.pages(episode_id, mode)? {
            match self.read(&url).await {
                Ok(PageSays::Player) => return Ok(true),
                Ok(PageSays::Absent) => {}
                Ok(PageSays::Unknown) => {
                    failure.get_or_insert(AniError::ParseFailed {
                        detail: format!("{LABEL}: a page that is neither a player nor a host's absence at {url}"),
                    });
                }
                Err(AniError::GateRefused) => return Err(AniError::GateRefused),
                Err(e) => {
                    failure.get_or_insert(e);
                }
            }
        }
        failure.map_or(Ok(false), Err)
    }

    async fn master_playlist_url(&self, episode_id: u64, mode: &str) -> Result<StreamSource> {
        let stream = self.stream_for(episode_id, mode, "best").await?;
        Ok(StreamSource {
            master_url: stream.url,
            referer: stream.referer,
            subtitles: stream.subtitles,
        })
    }

    /// The episode's two pages walked as its servers, megaplay's first
    /// ([`HostWalk::walk`]). Both answering their absence is the 404 the
    /// episode step reads as the episode's absence.
    async fn stream_for(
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
        self.hosts.walk(self, servers, mode, quality, None).await
    }

    async fn playlist(&self, url: &str, referer: Option<&str>) -> Result<String> {
        self.playlist_at(url, referer).await.map(|(body, _)| body)
    }

    async fn playlist_at(&self, url: &str, referer: Option<&str>) -> Result<(String, String)> {
        let mut req = FetchRequest::get(url);
        if let Some(r) = referer {
            req = req.header("Referer", r);
        }
        self.hosts
            .page(&req)
            .await
            .map(|page| (page.body, page.url))
    }

    /// No entry page: the show was not found by title, and nothing
    /// reads its year.
    async fn detail_year(&self, _slug: &str) -> Result<Option<u32>> {
        Ok(None)
    }

    async fn detail_page(&self, _slug: &str) -> Result<EntryPage> {
        Ok(EntryPage::default())
    }

    fn last_attempt_at(&self) -> Option<tokio::time::Instant> {
        self.hosts.last_attempt_at()
    }

    fn bound_attempt(&self, deadline: Option<tokio::time::Instant>) {
        self.hosts.bound_attempt(deadline);
    }
}

#[cfg(test)]
#[path = "direct_test.rs"]
mod tests;
