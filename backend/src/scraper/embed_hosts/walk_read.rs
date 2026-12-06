//! How the walk reads one server: the page, the payload or sources
//! it names, and the stream they resolve to — split from the walk so
//! each file stays inside the complexity ratchet's per-file bar.

use crate::error::{AniError, Result};
use crate::scraper::fetch::{Fetch, FetchRequest, FetchResponse};
use crate::scraper::provider::{is_cloudflare_interstitial, ResolvedStream, StreamSource};

use super::super::embed::{decode_embed, embed_origin, EmbedPayload};
use super::super::megaplay::{media_id, sources_url};
use super::super::megaplay_sources::parse_sources;
use super::super::servers::{request_of, ServerEmbed};
use super::{HostWalk, Page};

impl<F: Fetch> HostWalk<F> {
    /// The walk asking each embed page with the page's own origin as
    /// its `Referer`, rather than one fixed referer.
    #[must_use]
    pub fn referring_from_each_page(mut self) -> Self {
        self.page_referer = None;
        self
    }

    /// The walk reading megaplay's error card as the 404 it says
    /// ([`super::super::megaplay::is_error_card`]).
    #[must_use]
    pub fn reading_megaplay_card(mut self) -> Self {
        self.reads_megaplay_card = true;
        self
    }

    /// Whether `page` is a host's own answer that it has nothing at the
    /// address: zokoanime's not-found card, and megaplay's error card
    /// when this walk reads it.
    pub(crate) fn is_absence(&self, page: &str) -> bool {
        super::super::embed::is_not_found_page(page)
            || (self.reads_megaplay_card && super::super::megaplay::is_error_card(page))
    }

    /// The `Referer` the embed page at `url` is asked with.
    pub(crate) fn referer_for(&self, url: &str) -> String {
        match &self.page_referer {
            Some(fixed) => fixed.clone(),
            None => super::super::embed::embed_origin(url).unwrap_or_default(),
        }
    }

    /// Perform `req` and hand back the page with the URL it came
    /// from, refusing — after `check`, which judges the answer before
    /// anything reads it — challenge pages and non-success statuses
    /// as typed upstream errors.
    pub(crate) async fn page_checked(
        &self,
        req: &FetchRequest,
        check: impl FnOnce(&FetchResponse) -> Result<()>,
    ) -> Result<Page> {
        self.note_url(&req.url);
        let resp = self.fetch.fetch(req).await?;
        self.note_url(&resp.url);
        check(&resp)?;
        if is_cloudflare_interstitial(&resp.body) {
            let status = if resp.status >= 400 { resp.status } else { 403 };
            return Err(AniError::Upstream { status });
        }
        if !(200..300).contains(&resp.status) {
            return Err(AniError::Upstream {
                status: resp.status,
            });
        }
        Ok(Page {
            body: resp.body,
            url: resp.url,
        })
    }

    /// [`Self::page_checked`] with nothing judged first: the embed
    /// hosts, their sources endpoints and the CDN are origins of
    /// their own, and no request the walk makes is held to one.
    pub(crate) async fn page(&self, req: &FetchRequest) -> Result<Page> {
        self.page_checked(req, |_| Ok(())).await
    }

    /// [`Self::page`]'s body alone.
    pub(super) async fn content(&self, req: &FetchRequest) -> Result<String> {
        self.page(req).await.map(|page| page.body)
    }

    /// A server's stream, read from its embed page by the page's
    /// shape ([`Self::read_page`]), beside the URL the page came
    /// from: the transport follows redirects, so the host that served
    /// the page is what the walk judges the outcome by, what the
    /// reading of the page is keyed on, and it is not always the host
    /// the listing named. When nothing was served the listing's URL
    /// stands in for it; a failure is named for the host last asked
    /// ([`Self::last_url`]), not for this.
    ///
    /// The outcome's errors are [`Self::read_page`]'s and the embed
    /// fetch's own refusals and transport failures.
    pub(super) async fn read_server(&self, server: &ServerEmbed) -> (Result<EmbedPayload>, String) {
        // The embed host checks that a site sent the viewer. The
        // page is asked for by the row's request — on megaplay's
        // hosts its origin and path, without the network the listing
        // named ([`request_of`]) — which is also what tells two rows
        // apart, so a page is fetched at one URL whichever listed row
        // it was kept for.
        let embed = FetchRequest::get(request_of(&server.embed_url).to_owned())
            .header("Referer", self.referer_for(&server.embed_url));
        let page = match self.page(&embed).await {
            Ok(page) => page,
            Err(e) => return (Err(e), server.embed_url.clone()),
        };
        (self.read_page(&page.url, &page.body).await, page.url)
    }

    /// The stream a fetched embed page yields, by the page's shape: a
    /// page carrying the payload decodes in place; a page without it
    /// that names its media — megaplay's — has its host asked for the
    /// sources, with the page's own origin as the referer and the
    /// header its player sends; a page that is the host's own
    /// not-found card ([`is_not_found_page`]) is the host answering,
    /// under a 200 status, what a 404 would have — and is read as that
    /// status, so the walk steps over it as a server's own dead end
    /// and the episode step reads it as the episode's absence; a page
    /// with none of those shapes is a host the client does not read,
    /// an answered "nothing here".
    ///
    /// `served_by` is the URL the page came from, which is where the
    /// sources are asked for: megaplay's endpoint sits under the
    /// origin of the page whose player asks it, that player is served
    /// from megaplay's own host and from its numbered mirrors, and a
    /// redirect between them leaves the listing's URL naming a host
    /// that served no page and answers for no media of it. It is the
    /// URL the walk judges the page by ([`Self::read_server`]) and
    /// the one the stream's referer is taken from
    /// ([`Self::resolved`]), so the whole of what a page yields keys
    /// on the host that served it; the listing's URL keys what is
    /// decided before the page exists — which servers are tried, in
    /// what order, and what is asked for.
    ///
    /// # Errors
    /// [`AniError::Upstream`] with 404 for the host's own not-found
    /// page; [`AniError::NoResults`] for a page of no known shape; the
    /// sources fetch's own refusals and transport failures; a parse
    /// failure for a payload or a sources answer the client cannot
    /// use.
    pub(super) async fn read_page(&self, served_by: &str, page: &str) -> Result<EmbedPayload> {
        match decode_embed(page) {
            Err(AniError::NoResults) => {}
            decoded => return decoded,
        }
        let Some(id) = media_id(page) else {
            return Err(if self.is_absence(page) {
                AniError::Upstream { status: 404 }
            } else {
                AniError::NoResults
            });
        };
        let url = sources_url(served_by, id).ok_or_else(|| AniError::ParseFailed {
            detail: "megaplay embed page from a URL without an origin".into(),
        })?;
        let sources = FetchRequest::get(url)
            .header("Referer", embed_origin(served_by).unwrap_or_default())
            .header("X-Requested-With", "XMLHttpRequest");
        parse_sources(&self.content(&sources).await?)
    }

    /// A server's stream, validated the way the episode step needs
    /// it: the master fetched with the embed host's origin as the
    /// referer and required to be a playlist, the quality selected
    /// from it, and the chosen rendition, when one is chosen, fetched
    /// and required to be one too — the shared selection every
    /// provider's episode step runs
    /// ([`crate::scraper::hls::stream_url`]), run here over the walk's
    /// own fetches ([`crate::scraper::hls::PlaylistFetch`]) so a
    /// server that does not serve the play is one the walk steps
    /// over. A payload names a host that may be down — on 2026-09-12
    /// zokoanime's playlist host was, for every episode, while
    /// megaplay's served — and a master that answers can still front
    /// a rendition that refuses; either taken unasked ends the walk
    /// on a stream the episode step then fails on, sending the
    /// resolver to the next alias and never the next server.
    ///
    /// # Errors
    /// The fetches' own refusals and transport failures; a parse
    /// failure for a master that is not a playlist, as the episode
    /// step would report it.
    pub(super) async fn resolved(
        &self,
        served_by: &str,
        payload: EmbedPayload,
        quality: &str,
    ) -> Result<ResolvedStream> {
        // The referer is the origin of the page the stream was read
        // from, the host that served it, as the walk judges the page.
        let source = StreamSource {
            master_url: payload.src,
            referer: embed_origin(served_by),
            subtitles: payload.subtitles,
        };
        let url = crate::scraper::hls::stream_url(self, &source, quality).await?;
        Ok(ResolvedStream {
            url,
            referer: source.referer,
            subtitles: source.subtitles,
        })
    }
}
