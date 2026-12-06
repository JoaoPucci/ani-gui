//! HLS playlists as every provider hands them over: the master's
//! variant rows, the marker that tells a playlist from a page, and
//! the quality selection the resolver runs on the master a provider
//! resolved. Nothing here knows who fetched the bytes — whoever the
//! selection is handed does the fetching ([`PlaylistFetch`]), with
//! whatever its CDN requires of the request: for a provider, its own
//! [`Provider::playlist`].
//!
//! The policy: one validating fetch on every path, variant selection
//! for a concrete height, soft fallback only on an answered rendition
//! miss.

use crate::error::{AniError, Result};
use crate::scraper::provider::{Provider, StreamSource};

/// One variant row of a master playlist: the stream's vertical
/// resolution and its URI, as the script's `anidb_m3u8` carves them
/// out of `#EXT-X-STREAM-INF` stanzas.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MasterVariant {
    /// Vertical resolution from the stanza's `RESOLUTION=WxH`.
    pub height: u32,
    /// The variant's URI — the stanza's following line, as written.
    pub url: String,
}

/// The master playlist's variant rows, highest resolution first —
/// the order the script's `sort -g -r` produces. Stanzas without a
/// parseable `RESOLUTION` height, and I-frame stanzas (which carry
/// their URI inline and no playable stream), contribute nothing.
pub fn parse_master_variants(m3u8: &str) -> Vec<MasterVariant> {
    let mut out = Vec::new();
    let mut lines = m3u8.lines();
    while let Some(line) = lines.next() {
        if !line.starts_with("#EXT-X-STREAM-INF") || line.contains("I-FRAME") {
            continue;
        }
        let Some(height) = line
            .split("RESOLUTION=")
            .nth(1)
            .and_then(|rest| rest.split(',').next())
            .and_then(|res| res.split('x').nth(1))
            .and_then(|h| h.trim().parse().ok())
        else {
            continue;
        };
        let Some(url) = lines
            .by_ref()
            .find(|l| !l.starts_with('#') && !l.trim().is_empty())
        else {
            break;
        };
        out.push(MasterVariant {
            height,
            url: url.trim().to_string(),
        });
    }
    out.sort_by(|a, b| b.height.cmp(&a.height));
    out
}

/// The quality that keeps the adaptive master: what the built-in
/// player, the external players and Syncplay always ask for, each
/// choosing among the master's levels itself. Only a download asks
/// for another (`Config::download_quality`).
pub const MASTER: &str = "best";

/// The variant a quality setting selects, mirroring the script's
/// `select_quality` arms: `best` takes the highest, `worst` the
/// lowest, anything else the variant whose height matches the
/// setting exactly. A miss is `None` — the caller keeps the adaptive
/// master rather than guessing.
pub fn select_variant<'a>(
    variants: &'a [MasterVariant],
    quality: &str,
) -> Option<&'a MasterVariant> {
    match quality {
        "best" => variants.first(),
        "worst" => variants.last(),
        q => variants.iter().find(|v| v.height.to_string() == q),
    }
}

/// What the quality selection asks of whoever fetches its playlists
/// ([`stream_url`]): a playlist's body, alone and beside the URL that
/// served it, and nothing else. Every [`Provider`] is one, by its own
/// [`Provider::playlist`] and [`Provider::playlist_at`]; the trait
/// asks for no search, listing or identity, so a caller that is no
/// provider can be one too.
#[async_trait::async_trait]
pub trait PlaylistFetch: Send + Sync {
    /// A playlist body, fetched with `referer` when the source named
    /// one, challenge pages and non-success statuses refused as typed
    /// upstream errors — [`Provider::playlist`]'s contract.
    ///
    /// # Errors
    /// Upstream refusals and transport errors.
    async fn fetch_playlist(&self, url: &str, referer: Option<&str>) -> Result<String>;

    /// [`Self::fetch_playlist`] together with the URL the body was
    /// served from — [`Provider::playlist_at`]'s contract: the
    /// selection joins a rendition to this URL rather than the one
    /// asked for.
    ///
    /// # Errors
    /// As [`Self::fetch_playlist`].
    async fn fetch_playlist_at(&self, url: &str, referer: Option<&str>)
        -> Result<(String, String)>;
}

#[async_trait::async_trait]
impl<P: Provider + ?Sized> PlaylistFetch for P {
    async fn fetch_playlist(&self, url: &str, referer: Option<&str>) -> Result<String> {
        self.playlist(url, referer).await
    }

    async fn fetch_playlist_at(
        &self,
        url: &str,
        referer: Option<&str>,
    ) -> Result<(String, String)> {
        self.playlist_at(url, referer).await
    }
}

/// The stream URL a quality setting selects from a master playlist,
/// mirroring the script's `select_quality`. `best` keeps the adaptive
/// master URL (the player chooses among its levels) after one validating
/// fetch, and so does any setting on a master whose audio is in
/// renditions of its own, whose variants alone carry no sound; any
/// other setting parses its variants and returns the
/// matching height's URI resolved against the master's URL. Soft only
/// on a SERVED playlist that misses — an unserved height, an
/// unparseable body or variant URI — where the master URL comes back
/// and playback stays adaptive.
///
/// # Errors
/// The fetch's own failure: returning the master URL that just
/// failed would report success upstream — stamping availability,
/// caching a session the player cannot load — and a swallowed 429
/// would record breaker health instead of the rate-limit pause.
pub async fn stream_url<P: PlaylistFetch + ?Sized>(
    playlists: &P,
    source: &StreamSource,
    quality: &str,
) -> Result<String> {
    let master_url = source.master_url.as_str();
    let referer = source.referer.as_deref();
    // One validating fetch on EVERY path, best included: the
    // extracted URL is only a claim until the playlist answers,
    // and an unvalidated claim rides into breaker success,
    // availability, history, and a cached session the proxy
    // cannot load.
    // The manifest, beside the URL it was served from: the transport
    // follows redirects, and a master the CDN has moved answers from
    // where it landed, naming its renditions relative to that place.
    // Every URL handed back below is that one, so the session begins
    // where the stream is rather than one redirect behind it.
    let (body, served_from) = playlists.fetch_playlist_at(master_url, referer).await?;
    let master_url = served_from.as_str();
    if !is_hls_playlist(&body) {
        // 200 with an HTML page passes the status and interstitial
        // checks; success here would ride into the breaker,
        // availability, history, and a cached session for a stream
        // hls.js cannot load.
        return Err(AniError::ParseFailed {
            detail: "master URL did not answer with an HLS playlist".into(),
        });
    }
    // A master whose audio sits in renditions of its own has variants
    // that carry video alone: one of them on its own downloads silent.
    // The master goes to the tool, which applies the quality itself
    // (yt-dlp's resolution sort).
    if quality == MASTER || separate_audio(&body, master_url) {
        return Ok(master_url.to_string());
    }
    let variants = parse_master_variants(&body);
    let Some(variant) = select_variant(&variants, quality) else {
        tracing::debug!(quality, "quality not served, keeping adaptive master");
        return Ok(master_url.to_string());
    };
    let rendition = match url::Url::parse(master_url).and_then(|base| base.join(&variant.url)) {
        Ok(joined) => joined.to_string(),
        Err(_) => return Ok(master_url.to_string()),
    };
    // The rendition gets its own validating fetch: a dead
    // rendition behind a healthy master must not report success
    // — and an ANSWERED miss must not fail a play the served
    // adaptive master can carry, so that one falls back soft. A
    // refusal, rate limit, or transport failure is not a miss:
    // hls.js would request renditions through the same blocked
    // upstream, and masking it records breaker success and
    // stamps availability, history, and a cached session on a
    // blocked play.
    match playlists.fetch_playlist(&rendition, referer).await {
        // An HTML answer on the rendition is an answered miss like
        // a 404 — the validated adaptive master carries the play.
        Ok(body) if is_hls_playlist(&body) => Ok(rendition),
        Ok(_) => {
            tracing::debug!(
                quality,
                "rendition answered without a playlist, keeping adaptive master"
            );
            Ok(master_url.to_string())
        }
        Err(AniError::Upstream { status })
            if !AniError::Upstream { status }.is_provider_block() =>
        {
            tracing::debug!(
                quality,
                status,
                "rendition not served, keeping adaptive master"
            );
            Ok(master_url.to_string())
        }
        Err(e) => Err(e),
    }
}

/// Whether the master served from `url` names separate audio
/// renditions, read as the player reads it.
fn separate_audio(body: &str, url: &str) -> bool {
    url::Url::parse(url).is_ok_and(|u| {
        let read = crate::proxy::m3u8::as_the_player_reads(body.as_bytes(), &u);
        crate::scraper::audio_track::has_separate_audio(&read)
    })
}

/// The one marker every HLS playlist opens with; anything else is a
/// page, not a stream.
pub fn is_hls_playlist(body: &str) -> bool {
    body.trim_start().starts_with("#EXTM3U")
}

#[cfg(test)]
#[path = "hls_test.rs"]
mod tests;
