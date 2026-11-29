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
//! the site's sources endpoint for. The client reads a page by its
//! shape, not the host's name, tries the servers on hosts it can
//! read first, and takes the first that yields a stream.

pub mod ajax;
pub mod detail;
pub mod mal_check;
mod markup;
mod origin;
pub mod parse;
pub use crate::scraper::embed_hosts::{
    decode_embed, embed_origin, is_not_found_page, lang_of_track, media_id, parse_sources,
    sources_url,
};
pub use crate::scraper::embed_hosts::{
    embed, megaplay, megaplay_cipher, megaplay_sources, EmbedPayload,
};
pub use ajax::{
    chain_reserve, chain_worth, parse_episode_list, parse_server_listing, parse_servers,
    remainder_index, request_of, servers_for, ServerCaps, ServerEmbed, ServerListing,
    CHAIN_REQUESTS,
};
pub use detail::{
    parse_detail_genres, parse_detail_names, parse_detail_rating, parse_detail_year,
    parse_entry_page,
};
pub use parse::{parse_search, slug_id};

use crate::error::{AniError, Result};
#[cfg(test)]
use crate::scraper::embed_hosts::walk::{
    final_verdict, host_of, payload_missing_verdict, weightier,
};
use crate::scraper::embed_hosts::walk::{HostWalk, Page, Site};
use crate::scraper::fetch::{Fetch, FetchRequest};
use crate::scraper::provider::{
    encode_query, BrowseHit, EntryPage, EpisodeRef, Provider, ProviderId, ResolvedStream,
    StreamSource, Vouch,
};

/// The label hianime's walk of an episode's servers names it by in
/// its log lines and failure details.
const LABEL: &str = "hianime";

/// Provider origin. Overridable at the client level for tests, and
/// worth keeping overridable for real: the site's domain churns and
/// is filtered per ISP.
pub const HIANIME_BASE: &str = "https://hianime.fm";

/// The base a server's window is carved from: one request's worth
/// of patience is five twelfths of this, and every bounded server is
/// given the longest chain's worth — its page, its sources answer,
/// its master and the chosen rendition, four requests
/// ([`ajax::chain_reserve`]) — before the walk steps to the next
/// server. Sized against the walk's own budget: a
/// provider's whole attempt has twenty seconds, of which the search,
/// the entry and the listings take about a second and a half when
/// the site is healthy, and a host that holds a connection open
/// costs the transport its full ten-second wait. Six seconds a
/// server lets three servers be tried inside the attempt, where an
/// unbounded server's single stalled master would spend the whole
/// attempt with the site's other servers unasked — which is the
/// outage of 2026-09-12 as the walk would have met it.
///
/// The bound holds time back for the servers still to come, so it
/// applies to every server but the last. The last server — a lone
/// server included — runs on whatever the attempt has left: the
/// walk above the client cancels the attempt at its own deadline,
/// and the transport below it gives up on any one request at its
/// own wait, so an unanswered last server ends the attempt on one
/// of those two bounds rather than on this one. Holding the last
/// server to this bound would cut off a chain that is merely slower
/// than six seconds, with nobody left to give the time to. And the
/// bound is the most a bounded server gets, not the least: told the
/// attempt's deadline, the walk gives each bounded server its share
/// of what the attempt has left once a whole chain's worth is held
/// back for the last ([`ajax::ServerCaps`],
/// [`ajax::chain_reserve`]), so stalled servers cannot spend the
/// remainder that last server runs on. A chain's worth and not this
/// bound: the chain is four requests deep, and a bound spread over
/// four of them is less than a loaded host takes to answer. What is
/// held back is a share of the attempt and never the whole of what
/// is left of it: a bounded server keeps at least the share it would
/// have if what remained were the chain's worth exactly, that worth
/// split among the servers ahead and the last together. When the
/// attempt cannot fund both that share and the chain's worth behind
/// it, the chain's worth is what gives way, so no bounded server is
/// skipped — or cut off a moment into its chain — for want of a
/// window while the attempt still runs. That floor under the shares
/// is settled at the walk's first server and holds for the walk: a
/// floor worked out again for each server climbs as the servers
/// ahead run out, and the last of them would then be handed a wider
/// window than the first had out of less.
pub const SERVER_ATTEMPT_BUDGET: std::time::Duration = std::time::Duration::from_secs(6);

/// The hianime client: search, episode listing, and stream-URL
/// resolution over any [`Fetch`]. The walks reach it through
/// [`Provider`]. An episode's servers are walked on the embed hosts
/// ([`HostWalk`]), which this client hands the servers its site lists.
pub struct HianimeClient<F> {
    hosts: HostWalk<F>,
    base: String,
    /// The check of the pick by the show's MyAnimeList id, when the
    /// show has one and the route asks for it ([`mal_check`]).
    mal_check: Option<mal_check::MalCheck>,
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
            hosts: HostWalk::new(fetch, LABEL, format!("{base}/"), SERVER_ATTEMPT_BUDGET),
            base: base.to_string(),
            mal_check: None,
        }
    }

    /// The client checking its pick by `check`'s MyAnimeList id
    /// ([`mal_check`]) instead of screening its listings by genre.
    #[must_use]
    pub fn checking_mal(mut self, check: mal_check::MalCheck) -> Self {
        self.mal_check = Some(check);
        self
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
        parse_server_listing(&body)
    }
}

#[async_trait::async_trait]
impl<F: Fetch> Provider for HianimeClient<F> {
    fn id(&self) -> ProviderId {
        ProviderId::Hianime
    }

    /// With the pick checked by the show's MyAnimeList id, a listing's
    /// genre decides nothing: the id tells an adult listing that shares
    /// a name from the show.
    fn screens_by_genre(&self) -> bool {
        self.mal_check.is_none()
    }

    /// The MyAnimeList entry the listing's first episode's server
    /// listing names ([`mal_check::listed_mal`]), against the show's:
    /// the same entry vouches for it, another refuses it, and none —
    /// no episode, or no zokoanime row on the direct address — leaves
    /// it unnamed. Read once per listing and kept with its slug.
    async fn vouches_for(&self, slug: &str, episodes: &[EpisodeRef]) -> Result<Vouch> {
        let Some(check) = &self.mal_check else {
            return Ok(Vouch::Same);
        };
        let listed = match check.kept(slug) {
            Some(listed) => listed,
            None => {
                let Some(first) = episodes.first() else {
                    return Ok(Vouch::Unnamed);
                };
                let listed = mal_check::listed_mal(&self.servers(first.id).await?.servers);
                check.keep(slug, listed);
                listed
            }
        };
        let vouch = match listed {
            Some(n) if n == check.mal => Vouch::Same,
            Some(_) => Vouch::Other,
            None => Vouch::Unnamed,
        };
        if vouch != Vouch::Same {
            tracing::info!(
                slug,
                listed = ?listed,
                mal = check.mal,
                "hianime: the listing names another MyAnimeList entry, or none; not the pick"
            );
        }
        Ok(vouch)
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
        self.hosts
            .walk(self, listing.servers, mode, quality, doubt)
            .await
    }

    async fn playlist(&self, url: &str, referer: Option<&str>) -> Result<String> {
        self.playlist_at(url, referer).await.map(|(body, _)| body)
    }

    /// The playlist beside the URL that served it: the transport
    /// follows redirects and reports where it ended, so a master the
    /// CDN has moved is read from where it landed.
    async fn playlist_at(&self, url: &str, referer: Option<&str>) -> Result<(String, String)> {
        let mut req = FetchRequest::get(url);
        if let Some(r) = referer {
            req = req.header("Referer", r);
        }
        self.page(&req).await.map(|page| (page.body, page.url))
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
