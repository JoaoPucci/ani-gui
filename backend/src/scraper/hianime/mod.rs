//! Native client for hianime — the second stream provider, and the
//! one `ani-cli` moved to when anidb.app went dark in September 2026.
//!
//! The flow: a search page (HTML) → per-entry episode list and
//! per-episode server list (JSON envelopes wrapping HTML, answered
//! only to `X-Requested-With`) → a server's base64 hash decodes to an
//! embed URL on a separate host → the embed page carries a blob that
//! XOR-decodes to the player's JSON, whose `src` is the master
//! playlist and whose `subtitles` are sidecar tracks. The CDN checks
//! the origin of the page the payload came from as `Referer` on every
//! playlist fetch — the host that served it, which a redirect can
//! make something other than the host the listing named.
//!
//! An episode lists several servers, named by slot, and the site
//! moves the slots between embed hosts, and the hosts differ in how
//! their pages expose the stream: zokoanime's carry the blob;
//! megaplay's carry no payload, only the media id its player asks
//! megaplay's own sources endpoint for. The client reads a page by its
//! shape, not the host's name, tries the servers on hosts it can
//! read first, and takes the first that yields a stream.

pub mod ajax;
pub mod detail;
mod markup;
mod origin;
pub mod parse;
pub use ajax::{parse_episode_list, parse_server_listing, parse_servers, ServerListing};
pub use detail::{
    parse_detail_genres, parse_detail_names, parse_detail_rating, parse_detail_year,
    parse_entry_page,
};
pub use parse::{parse_search, slug_id};

use crate::error::{AniError, Result};
use crate::scraper::embed_hosts::servers::ServerEmbed;
use crate::scraper::embed_hosts::walk::{HostWalk, Page, Site};
use crate::scraper::embed_hosts::SERVER_ATTEMPT_BUDGET;
use crate::scraper::fetch::{Fetch, FetchRequest};
use crate::scraper::hls::PlaylistFetch;
use crate::scraper::provider::{
    encode_query, BrowseHit, EntryPage, EpisodeRef, Provider, ProviderId, ResolvedStream,
    StreamSource,
};

/// The label hianime's walk of an episode's servers names it by in
/// its log lines and failure details.
const LABEL: &str = "hianime";

/// Provider origin. Overridable at the client level for tests, and
/// worth keeping overridable for real: the site's domain churns and
/// is filtered per ISP.
pub const HIANIME_BASE: &str = "https://hianime.fm";

/// The `Referer` the pages hianime's server rows name are asked with:
/// the origin of the site that sent the viewer, `origin` or the
/// production one. A page played from what hianime listed, without
/// hianime, is asked with it too.
#[must_use]
pub fn page_referer(origin: Option<&str>) -> String {
    format!("{}/", origin.unwrap_or(HIANIME_BASE))
}

/// The hianime client: search, episode listing, and stream-URL
/// resolution over any [`Fetch`]. The walks reach it through
/// [`Provider`]. An episode's servers are walked on the embed hosts
/// ([`HostWalk`]), which this client hands the servers its site lists.
pub struct HianimeClient<F> {
    hosts: HostWalk<F>,
    base: String,
    /// The server rows read since a sink last took them
    /// ([`Provider::take_heard_servers`]).
    heard: std::sync::Mutex<Vec<(u64, Vec<ServerEmbed>)>>,
}

impl<F: Fetch> HianimeClient<F> {
    /// A client against the production origin.
    pub fn new(fetch: F) -> Self {
        Self::with_base(fetch, HIANIME_BASE)
    }

    /// A client against `base` — a stub origin in tests, a mirror
    /// when the canonical domain is filtered.
    pub fn with_base(fetch: F, base: &str) -> Self {
        Self {
            // The embed host checks that the site sent the viewer.
            hosts: HostWalk::new(
                fetch,
                LABEL,
                page_referer(Some(base)),
                SERVER_ATTEMPT_BUDGET,
            ),
            base: base.to_string(),
            heard: std::sync::Mutex::default(),
        }
    }

    /// Replace the per-server budget — the seam the stalled-host
    /// tests drive; production keeps [`SERVER_ATTEMPT_BUDGET`].
    #[cfg(test)]
    pub(crate) fn with_server_budget(mut self, budget: std::time::Duration) -> Self {
        self.hosts.set_server_budget(budget);
        self
    }

    /// The transport this client fetches through.
    pub fn transport(&self) -> &F {
        self.hosts.transport()
    }

    /// The site's AJAX endpoints answer only to a request that says
    /// it is one.
    fn ajax(&self, path: &str) -> FetchRequest {
        self.on_origin(path)
            .header("X-Requested-With", "XMLHttpRequest")
    }

    /// A request for `path` on the client's origin, held to it: it
    /// follows only the redirects that stay there, and an answer from
    /// anywhere else is refused ([`origin::refuse_foreign`]).
    fn on_origin(&self, path: &str) -> FetchRequest {
        FetchRequest::get(format!("{}{path}", self.base)).held_to_origin()
    }

    /// Perform `req` and hand back the page with the URL it came
    /// from, refusing an answer to a request held to the origin that
    /// came from elsewhere ([`origin::refuse_foreign`]), challenge
    /// pages and non-success statuses as typed upstream errors.
    async fn page(&self, req: &FetchRequest) -> Result<Page> {
        self.hosts
            .page_checked(req, |resp| origin::refuse_foreign(&self.base, req, resp))
            .await
    }

    /// [`Self::page`]'s body alone — the site's own endpoints, whose
    /// every caller parses the content and cares about no host but
    /// the one it asked.
    async fn content(&self, req: &FetchRequest) -> Result<String> {
        self.page(req).await.map(|page| page.body)
    }

    /// An episode's servers, as the site lists them, with the
    /// listing's uncertainty per mode.
    async fn servers(&self, episode_id: u64) -> Result<ServerListing> {
        let body = self
            .content(&self.ajax(&format!(
                "/api/theme/episode/servers?episodeId={episode_id}"
            )))
            .await?;
        let listing = parse_server_listing(&body)?;
        // A listing read whole is the episode's rows as the site lists
        // them now, kept for whoever takes them; one with a row the
        // client could not read is not, since it would stand in for
        // rows that are still listed.
        if listing.unreadable_modes.is_empty() && !listing.unknown_modes {
            self.heard
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner)
                .push((episode_id, listing.servers.clone()));
        }
        Ok(listing)
    }
}

#[async_trait::async_trait]
impl<F: Fetch> Provider for HianimeClient<F> {
    fn id(&self) -> ProviderId {
        ProviderId::Hianime
    }

    async fn search(&self, query: &str) -> Result<Vec<BrowseHit>> {
        let req = self.on_origin(&format!("/search?keyword={}", encode_query(query)));
        let body = self.content(&req).await?;
        parse_search(&body)
    }

    async fn episodes(&self, slug: &str) -> Result<Vec<EpisodeRef>> {
        let id = slug_id(slug).ok_or_else(|| AniError::ParseFailed {
            detail: format!("hianime slug without numeric tail: {slug}"),
        })?;
        let body = self
            .content(&self.ajax(&format!("/api/theme/episode/list/{id}")))
            .await?;
        parse_episode_list(&body)
    }

    async fn has_mode(&self, episode_id: u64, mode: &str) -> Result<bool> {
        // A mode with rows the client could not read is a parse
        // failure, never the absence the mode probe would persist.
        self.servers(episode_id).await?.mode_readable(mode)
    }

    async fn master_playlist_url(&self, episode_id: u64, mode: &str) -> Result<StreamSource> {
        // The walk of the servers at the adaptive quality: the master
        // that answered, from the first server that serves.
        let stream = self.stream_for(episode_id, mode, "best").await?;
        Ok(StreamSource {
            master_url: stream.url,
            referer: stream.referer,
            subtitles: stream.subtitles,
            separate_audio: stream.separate_audio,
        })
    }

    async fn stream_for(
        &self,
        episode_id: u64,
        mode: &str,
        quality: &str,
    ) -> Result<ResolvedStream> {
        // The listing is the site's own, and a failure to read it or
        // reach it is the chain failing at its first step
        // ([`stream_server_verdict`]).
        let listing = self
            .servers(episode_id)
            .await
            .map_err(|e| stream_server_verdict(e, Site::at("servers", &self.base)))?;
        // The listing's attempt, read before any host's fetch moves
        // the transport's stamp: the doubt below is this attempt's
        // finding, and the gate is told when it was observed.
        let listing_at = self.hosts.transport().last_attempt_at();
        // The mode's rows the client could not read are a parse
        // failure before any embed page is asked for.
        listing
            .mode_readable(mode)
            .map_err(|e| stream_server_verdict(e, Site::at("servers", &self.base)))?;
        // A row of the mode the client could not read, or a row typed
        // with a mode it does not know, stays a doubt through the
        // walk: should no server serve a stream, the verdict is the
        // mode's uncertainty, never the answered absence — that row
        // may have been the server. The doubt rides with the listing
        // attempt's instant and is named for the listing, as a host's
        // failure rides with its own and is named for the host.
        let doubt = listing
            .uncertain_for(mode)
            .then(|| (listing_at, Site::at("servers", &self.base)));
        self.hosts.walk(listing.servers, mode, quality, doubt).await
    }

    /// A playlist of the embed hosts' CDN, fetched as the walk
    /// fetches it ([`HostWalk`]'s [`PlaylistFetch`]): no request of
    /// that chain is held to hianime's origin, so there is nothing of
    /// the client's own to judge the answer by.
    async fn playlist(&self, url: &str, referer: Option<&str>) -> Result<String> {
        self.hosts.fetch_playlist(url, referer).await
    }

    /// The playlist beside the URL that served it: the transport
    /// follows redirects and reports where it ended, so a master the
    /// CDN has moved is read from where it landed.
    async fn playlist_at(&self, url: &str, referer: Option<&str>) -> Result<(String, String)> {
        self.hosts.fetch_playlist_at(url, referer).await
    }

    async fn detail_year(&self, slug: &str) -> Result<Option<u32>> {
        self.detail_page(slug).await.map(|page| page.year)
    }

    /// The entry page read once: its Aired row's year, the names its
    /// Japanese and Synonyms rows carry, its genres and the age rating
    /// its own heading gives. A missing page is the soft empty page, as
    /// a page without the rows is.
    async fn detail_page(&self, slug: &str) -> Result<EntryPage> {
        match self.content(&self.on_origin(&format!("/{slug}"))).await {
            Ok(body) => Ok(parse_entry_page(&body)),
            Err(AniError::Upstream { status })
                if !AniError::Upstream { status }.is_provider_block() =>
            {
                Ok(EntryPage::default())
            }
            Err(e) => Err(e),
        }
    }

    fn last_attempt_at(&self) -> Option<tokio::time::Instant> {
        self.hosts.last_attempt_at()
    }

    fn bound_attempt(&self, deadline: Option<tokio::time::Instant>) {
        self.hosts.bound_attempt(deadline);
    }

    fn last_attempt_unreached(&self) -> bool {
        self.hosts.transport().last_attempt_unreached()
    }

    fn take_heard_servers(&self) -> Vec<(u64, Vec<ServerEmbed>)> {
        std::mem::take(
            &mut *self
                .heard
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner),
        )
    }
}

/// The verdict hianime's client answers for an episode its chain did
/// not serve ([`crate::scraper::embed_hosts::walk::stream_server_verdict`]),
/// named for hianime.
fn stream_server_verdict(weather: AniError, site: Site) -> AniError {
    crate::scraper::embed_hosts::walk::stream_server_verdict(LABEL, weather, site)
}

#[cfg(test)]
#[path = "hianime_test.rs"]
mod tests;

#[cfg(test)]
#[path = "hianime_origin_test.rs"]
mod origin_tests;

#[cfg(test)]
#[path = "hianime_prop_test.rs"]
mod prop_tests;
