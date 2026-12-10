//! HLS manifest rewriting.
//!
//! When the embedded `<video>` + hls.js player asks for a master playlist,
//! the streaming proxy fetches it from the upstream CDN, parses it, and
//! rewrites every network URI the parsed tags carry — variants,
//! renditions, segments, keys, init segments, session keys and data —
//! to flow back through itself with HMAC-signed tokens. A tag the
//! parser does not know that names a URI is dropped, and so is a
//! playlist entry that is not a network URI (see below). The player
//! reads the result with hls.js rather than m3u8-rs, so the rewrite
//! then reads its own output the way hls.js does — lines ended at
//! `\r`, `\n`, U+2028 and U+2029, attribute names trimmed — and drops
//! any line through which hls.js would still fetch something off the
//! proxy ([`super::m3u8_guard`]). That way:
//!
//! - Browser fetches see only `127.0.0.1:<port>` URLs (no CORS pain).
//! - The upstream `Referer:` requirement is enforced server-side per
//!   request (browsers can't reliably set arbitrary `Referer:` headers).
//! - Tampering with segment URLs is detectable (HMAC mismatch).
//!
//! ## Functions
//!
//! - [`rewrite_master`] — parse a master playlist, rewrite each
//!   `EXT-X-STREAM-INF`, `EXT-X-I-FRAME-STREAM-INF`, `EXT-X-MEDIA`,
//!   `EXT-X-SESSION-KEY` and `EXT-X-SESSION-DATA` URI — dropping a
//!   variant or rendition that is not a network URI — and return the
//!   new manifest.
//! - [`rewrite_served`] — what the master route serves: a master
//!   rewritten as one, or the media playlist a single-quality source
//!   serves in its place rewritten as media, told apart by hls.js's
//!   own test for a media playlist.
//! - [`rewrite_media`] — parse a media playlist, rewrite each segment
//!   URI, key URI, and init-segment URI.
//! - `build_proxy_uri` (private) — leave media that is not a network
//!   URI (an inline `data:` key or init segment, a key a player
//!   resolves by its own scheme) as written, and otherwise build a
//!   proxy URL for the resolved URI with HMAC token; `playlist_uri`
//!   (private) does the same for a playlist a master names, except
//!   that one which is not a network URI — an inline `data:` playlist —
//!   drops its entry ([`super::m3u8_reach`]). The URL is marked `k=pl` when a master
//!   names it as a playlist — with its kind of stream and the key the
//!   session keeps the master's variables under — and `k=md` when it
//!   names media — a master's session key or session data, anything a
//!   media playlist names, a segment with the stream it feeds and the
//!   playback it buys. The token signs the marks with the upstream.
//! - [`names_a_playlist`] — whether the segment route is fetching a
//!   playlist: by that mark, or for an unmarked URL by a lowercase
//!   `.m3u8` path.
//!
//! A tag the parser does not know whose text contains `URI=` — a
//! low-latency part (`EXT-X-PART`), a preload hint, a rendition report,
//! a content steering server (`EXT-X-CONTENT-STEERING`) — and a date
//! range whose client attributes name an asset (`…URI`, `…-LIST`), are
//! dropped rather than rewritten or left pointing upstream. Those
//! checks read the text as m3u8-rs splits it; a spelling only hls.js
//! reads as a URI (`URI ="…"`) is caught by the check of the output. A URI
//! built from `EXT-X-DEFINE` variables is read as the URI they spell:
//! the variables are substituted before the parse
//! ([`super::m3u8_define`]), a media playlist importing its master's.
//!
//! All functions are pure (no I/O). Property tests target idempotency,
//! that every playlist a master names comes back on the proxy, that
//! every network URI a media playlist names does — what a media
//! playlist keeps as written is no fetch — and that nothing hls.js
//! would read from the output, as an hls.js-style reading finds it,
//! is fetched past the proxy.

use base64::Engine;
use url::Url;

use crate::error::{AniError, Result};
use crate::proxy::host_budget_demand::Stream;
use crate::proxy::m3u8_guard::keep_player_view_on_proxy;
use crate::proxy::m3u8_lines::{player_lines, reads_as_media};
use crate::proxy::m3u8_reach::{reach, Reach};
use crate::proxy::token::{sign_marked, AppSecret, SessionId};

/// How the proxy should render rewritten URIs back into the manifest.
/// Path style: `/s/<session>/seg?u=<base64-url-encoded-original>&t=<hmac>`,
/// with `&k=pl&s=<stream>[&v=<variables key>]` on a URI a master names as a
/// playlist and `&k=md[&r=<stream>&d=<ms>]` on one that names media — a
/// master's session key or session data, anything a media playlist
/// names — every mark signed with the upstream by the token.
#[derive(Debug, Clone)]
pub struct ProxyOrigin {
    /// e.g. `http://127.0.0.1:42337` — no trailing slash.
    pub base: String,
}

impl ProxyOrigin {
    /// Build from host and port.
    #[must_use]
    pub fn new(host: &str, port: u16) -> Self {
        Self {
            base: format!("http://{host}:{port}"),
        }
    }

    /// Render the segment URL the player will fetch.
    #[must_use]
    pub fn segment_url(&self, session: SessionId, original: &str, token: &str) -> String {
        let encoded = base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(original.as_bytes());
        format!(
            "{}/s/{}/seg?u={}&t={}",
            self.base,
            session.as_string(),
            encoded,
            token
        )
    }

    /// Render the URL the player fetches for `original` with `marks`
    /// beside the token — the query pairs the token signs with it.
    #[must_use]
    pub fn marked_url(
        &self,
        session: SessionId,
        original: &str,
        token: &str,
        marks: &str,
    ) -> String {
        let url = self.segment_url(session, original, token);
        if marks.is_empty() {
            url
        } else {
            format!("{url}&{marks}")
        }
    }
}

/// Whether the segment route is fetching a playlist. HLS names a
/// playlist by where it appears, not by its URL, so the rewrite marks
/// each URI it writes: a playlist a master names is a playlist,
/// whatever its URL looks like — a rendition may sit at `INDEX.M3U8`
/// or `playlist?id=720` — and what a media playlist names, and a
/// master's session key or session data, is media, even at a path
/// ending in `.M3U8`. Only a URL without either mark goes by
/// its path, and then by the lowercase `.m3u8` it always matched.
#[must_use]
pub fn names_a_playlist(kind: Option<&str>, upstream: &Url) -> bool {
    match kind {
        Some("pl") => true,
        Some("md") => false,
        _ => upstream.path().ends_with(".m3u8"),
    }
}

/// What a rewritten URI points at, which decides how the segment route
/// serves it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Kind<'a> {
    /// A playlist carrying a kind of stream, fetched and rewritten,
    /// with the key the session keeps the variables of the master that
    /// named it under — empty when it defines none.
    Playlist(Stream, &'a str),
    /// A key, an init segment, a master's session key or data,
    /// streamed through.
    Media,
    /// A media segment, streamed through: the kind of stream it feeds
    /// and the playback it buys, in milliseconds.
    Segment(Stream, u64),
}

/// The marks a proxied URI of `kind` carries after its token, in the
/// order the segment route reads them back ([`super::marks_of`]): the
/// playlist-or-media mark `k`, then a playlist's stream `s` and its
/// master's variables' key `v`, or a segment's stream `r` and playback
/// `d`.
fn marks(kind: Kind<'_>) -> String {
    match kind {
        Kind::Playlist(stream, "") => format!("k=pl&s={}", stream.slot()),
        Kind::Playlist(stream, vars) => format!("k=pl&s={}&v={vars}", stream.slot()),
        Kind::Media => "k=md".to_owned(),
        Kind::Segment(stream, millis) => format!("k=md&r={}&d={millis}", stream.slot()),
    }
}

/// Rewrite a master playlist. Returns the new manifest as a string.
///
/// `master_url` is the upstream URL the manifest came from; it's used to
/// resolve relative URIs.
///
/// # Errors
/// Returns [`AniError::ParseFailed`] if the input isn't a valid HLS master
/// playlist.
pub fn rewrite_master(
    body: &[u8],
    master_url: &Url,
    origin: &ProxyOrigin,
    session: SessionId,
    secret: &AppSecret,
) -> Result<String> {
    rewrite_master_naming(body, master_url, origin, session, secret, "")
}

/// [`rewrite_master`] for a master whose variables the session keeps
/// under the key `vars`: the key travels, signed, in the URI of every playlist
/// it names, for that playlist to import this response's variables, not
/// whatever the master says when next served.
///
/// # Errors
/// As [`rewrite_master`].
pub fn rewrite_master_naming(
    body: &[u8],
    master_url: &Url,
    origin: &ProxyOrigin,
    session: SessionId,
    secret: &AppSecret,
    vars: &str,
) -> Result<String> {
    rewrite_master_with(body, master_url, origin, session, secret, vars, None)
}

/// [`rewrite_master_naming`] for a session whose play asks for `audio`:
/// each audio group starts on the rendition the play's mode asks for
/// ([`crate::scraper::audio_track::start_on`]).
fn rewrite_master_with(
    body: &[u8],
    master_url: &Url,
    origin: &ProxyOrigin,
    session: SessionId,
    secret: &AppSecret,
    vars: &str,
    audio: Option<crate::scraper::audio_track::Wanted>,
) -> Result<String> {
    let body =
        super::m3u8_define::substitute(body, master_url, &super::m3u8_define::Variables::new());
    let body = &*player_lines(&body);
    let parsed = m3u8_rs::parse_master_playlist_res(body).map_err(|e| AniError::ParseFailed {
        detail: format!("master parse: {e}"),
    })?;
    let mut out = parsed;

    let playlist = |uri: &str, stream: Stream| -> Result<Option<String>> {
        let resolved = resolve(master_url, uri)?;
        let kind = Kind::Playlist(stream, vars);
        Ok(playlist_uri(&resolved, origin, session, secret, kind))
    };
    // A playlist entry the proxy cannot carry is dropped whole.
    let mut variants = Vec::with_capacity(out.variants.len());
    for mut v in std::mem::take(&mut out.variants) {
        if let Some(uri) = playlist(&v.uri, Stream::Main)? {
            v.uri = uri;
            variants.push(v);
        }
    }
    out.variants = variants;
    let mut alternatives = Vec::with_capacity(out.alternatives.len());
    for mut a in std::mem::take(&mut out.alternatives) {
        let stream = alternative_stream(&a.media_type);
        match a
            .uri
            .as_deref()
            .map(|uri| playlist(uri, stream))
            .transpose()?
        {
            Some(None) => continue,
            Some(uri) => a.uri = uri,
            None => {}
        }
        alternatives.push(a);
    }
    out.alternatives = alternatives;
    if let Some(wanted) = audio {
        crate::scraper::audio_track::start_on(&mut out.alternatives, wanted);
    }
    for key in &mut out.session_key {
        if let Some(uri) = key.0.uri.as_mut() {
            let resolved = resolve(master_url, uri)?;
            *uri = build_proxy_uri(&resolved, origin, session, secret, Kind::Media);
        }
    }
    for data in &mut out.session_data {
        if let m3u8_rs::SessionDataField::Uri(uri) = &mut data.field {
            let resolved = resolve(master_url, uri)?;
            *uri = build_proxy_uri(&resolved, origin, session, secret, Kind::Media);
        }
    }
    out.unknown_tags.retain(|tag| !names_a_uri(tag));

    let mut buf = Vec::with_capacity(body.len());
    out.write_to(&mut buf).map_err(|e| AniError::ParseFailed {
        detail: format!("master serialize: {e}"),
    })?;
    String::from_utf8(buf)
        .map(|out| keep_player_view_on_proxy(&out, origin))
        .map_err(|e| AniError::ParseFailed {
            detail: format!("master utf8: {e}"),
        })
}

/// `body`, served from `url`, as the rewrite and the player read it:
/// its `EXT-X-DEFINE` variables substituted and its lines ended where
/// hls.js ends them. What a tool is told about a master
/// ([`crate::scraper::audio_track::hint`]) is read from this, so it
/// agrees with what the proxy serves the built-in player.
#[must_use]
pub fn as_the_player_reads(body: &[u8], url: &Url) -> Vec<u8> {
    as_the_player_reads_importing(body, url, &super::m3u8_define::Variables::new())
}

/// [`as_the_player_reads`] for a media playlist that may import its
/// master's variables, `imported` ([`master_variables`]): what
/// [`rewrite_media_importing`] reads it as.
#[must_use]
pub fn as_the_player_reads_importing(
    body: &[u8],
    url: &Url,
    imported: &super::m3u8_define::Variables,
) -> Vec<u8> {
    let substituted = super::m3u8_define::substitute(body, url, imported);
    player_lines(&substituted).into_owned()
}

/// [`rewrite_served`] for a session whose play asks for `audio`.
///
/// # Errors
/// As [`rewrite_served`].
pub fn rewrite_served_for(
    body: &[u8],
    url: &Url,
    origin: &ProxyOrigin,
    session: SessionId,
    secret: &AppSecret,
    vars: &str,
    audio: Option<crate::scraper::audio_track::Wanted>,
) -> Result<String> {
    let parsed = super::m3u8_define::substitute(body, url, &super::m3u8_define::Variables::new());
    if reads_as_media(&player_lines(&parsed)) {
        rewrite_media(body, url, origin, session, secret)
    } else {
        rewrite_master_with(body, url, origin, session, secret, vars, audio)
    }
}

/// Rewrite what the session's URL served: a master, or — from a source
/// with a single quality — the media playlist of the main stream
/// itself. Which one it is goes by hls.js's test — any line starting
/// `#EXTINF:` or `#EXT-X-TARGETDURATION:` makes a media playlist —
/// applied to the body as the master rewrite would parse it, its
/// variables substituted. m3u8-rs parses
/// a media playlist as a master without failing, a master with no
/// variants, so a failed master parse cannot tell them apart.
///
/// # Errors
/// As [`rewrite_master`] for a master and [`rewrite_media`] for a media
/// playlist.
pub fn rewrite_served(
    body: &[u8],
    url: &Url,
    origin: &ProxyOrigin,
    session: SessionId,
    secret: &AppSecret,
    vars: &str,
) -> Result<String> {
    rewrite_served_for(body, url, origin, session, secret, vars, None)
}

/// The kind of stream an `EXT-X-MEDIA` rendition carries. An alternate
/// video rendition replaces the main stream rather than adding to it.
fn alternative_stream(media_type: &m3u8_rs::AlternativeMediaType) -> Stream {
    match media_type {
        m3u8_rs::AlternativeMediaType::Audio => Stream::Audio,
        m3u8_rs::AlternativeMediaType::Subtitles => Stream::Subtitles,
        _ => Stream::Main,
    }
}

/// Rewrite a media (variant) playlist of the main stream. Returns the
/// new manifest as a string.
///
/// # Errors
/// Returns [`AniError::ParseFailed`] if the input isn't a valid HLS media
/// playlist.
pub fn rewrite_media(
    body: &[u8],
    media_url: &Url,
    origin: &ProxyOrigin,
    session: SessionId,
    secret: &AppSecret,
) -> Result<String> {
    rewrite_media_as(body, media_url, origin, session, secret, Stream::Main)
}

/// [`rewrite_media`] for a playlist of `stream`: each media segment's
/// proxied URI names that stream and the segment's duration.
///
/// # Errors
/// As [`rewrite_media`].
pub fn rewrite_media_as(
    body: &[u8],
    media_url: &Url,
    origin: &ProxyOrigin,
    session: SessionId,
    secret: &AppSecret,
    stream: Stream,
) -> Result<String> {
    rewrite_media_importing(
        body,
        media_url,
        origin,
        session,
        secret,
        stream,
        &super::m3u8_define::Variables::new(),
    )
}

/// The variables a master defines, for the media playlists it names
/// to import.
#[must_use]
pub fn master_variables(body: &[u8], master_url: &Url) -> super::m3u8_define::Variables {
    super::m3u8_define::defined(
        &String::from_utf8_lossy(body),
        master_url,
        &super::m3u8_define::Variables::new(),
    )
}

/// [`rewrite_media_as`] for a playlist that may import its master's
/// variables, `imported`.
///
/// # Errors
/// As [`rewrite_media`].
pub fn rewrite_media_importing(
    body: &[u8],
    media_url: &Url,
    origin: &ProxyOrigin,
    session: SessionId,
    secret: &AppSecret,
    stream: Stream,
    imported: &super::m3u8_define::Variables,
) -> Result<String> {
    let body = &*as_the_player_reads_importing(body, media_url, imported);
    let parsed = m3u8_rs::parse_media_playlist_res(body).map_err(|e| AniError::ParseFailed {
        detail: format!("media parse: {e}"),
    })?;
    let mut out = parsed;

    for seg in &mut out.segments {
        let resolved = resolve(media_url, &seg.uri)?;
        // What the fetch of this segment feeds and buys, for the
        // budget to know what the player needs.
        let millis = (f64::from(seg.duration) * 1000.0).round();
        #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
        let millis = millis.max(0.0) as u64;
        seg.uri = build_proxy_uri(
            &resolved,
            origin,
            session,
            secret,
            Kind::Segment(stream, millis),
        );
        if let Some(map) = seg.map.as_mut() {
            let r = resolve(media_url, &map.uri)?;
            map.uri = build_proxy_uri(&r, origin, session, secret, Kind::Media);
        }
        if let Some(k) = seg.key.as_mut() {
            if let Some(uri) = k.uri.as_mut() {
                let r = resolve(media_url, uri)?;
                *uri = build_proxy_uri(&r, origin, session, secret, Kind::Media);
            }
        }
        seg.unknown_tags.retain(|tag| !names_a_uri(tag));
        if seg.daterange.as_ref().is_some_and(daterange_names_a_uri) {
            seg.daterange = None;
        }
    }
    out.unknown_tags.retain(|tag| !names_a_uri(tag));

    let mut buf = Vec::with_capacity(body.len());
    out.write_to(&mut buf).map_err(|e| AniError::ParseFailed {
        detail: format!("media serialize: {e}"),
    })?;
    String::from_utf8(buf)
        .map(|out| keep_player_view_on_proxy(&out, origin))
        .map_err(|e| AniError::ParseFailed {
            detail: format!("media utf8: {e}"),
        })
}

/// Whether a tag the parser does not know carries a URI, by the text
/// `URI=` — a low-latency part, preload hint or rendition report, a
/// content steering server. The rewrite cannot follow what it does not parse,
/// so such a tag is dropped rather than left pointing upstream; the
/// player and the tools fall back to whole segments and the master's
/// own variants without it.
fn names_a_uri(tag: &m3u8_rs::ExtTag) -> bool {
    tag.rest
        .as_deref()
        .is_some_and(|rest| rest.contains("URI="))
}

/// Whether a date range points at something to fetch — an
/// interstitial's asset or asset list. Dropped for the same reason.
fn daterange_names_a_uri(range: &m3u8_rs::DateRange) -> bool {
    [&range.x_prefixed, &range.other_attributes]
        .into_iter()
        .flatten()
        .flat_map(std::collections::HashMap::keys)
        .any(|name| name.ends_with("URI") || name.ends_with("-LIST"))
}

/// Resolve a URI string (absolute or relative) against a base URL.
fn resolve(base: &Url, uri: &str) -> Result<Url> {
    base.join(uri).map_err(|e| AniError::ParseFailed {
        detail: format!("resolve {uri:?} against {base}: {e}"),
    })
}

/// The URI the rewritten manifest names for the media at `upstream`
/// ([`super::m3u8_reach`]): a URI already on the proxy, or one that is
/// no network fetch — an inline `data:` key or init segment, a key a
/// player resolves by a scheme of its own — is kept as written; a
/// network URI becomes a fresh proxy URL with its token.
fn build_proxy_uri(
    upstream: &Url,
    origin: &ProxyOrigin,
    session: SessionId,
    secret: &AppSecret,
    kind: Kind<'_>,
) -> String {
    let upstream_str = upstream.as_str();
    if reach(upstream, origin, false) == Reach::AsWritten {
        return upstream_str.to_owned();
    }
    let marks = marks(kind);
    let tok = sign_marked(secret, session, upstream_str, &marks);
    origin.marked_url(session, upstream_str, &tok, &marks)
}

/// The URI the rewritten manifest names for the playlist at
/// `upstream`, as [`build_proxy_uri`] writes it, or `None` when the
/// entry is dropped: a playlist that is no network fetch — an inline
/// `data:` playlist — would be loaded and parsed by the player, which
/// would fetch what it names past the proxy.
fn playlist_uri(
    upstream: &Url,
    origin: &ProxyOrigin,
    session: SessionId,
    secret: &AppSecret,
    kind: Kind<'_>,
) -> Option<String> {
    (reach(upstream, origin, true) != Reach::Dropped)
        .then(|| build_proxy_uri(upstream, origin, session, secret, kind))
}

#[cfg(test)]
#[path = "m3u8_define_test.rs"]
mod define_tests;
#[cfg(test)]
#[path = "m3u8_escape_test.rs"]
mod escape_tests;
#[cfg(test)]
#[path = "m3u8_player_attrs.rs"]
mod player_attrs;
#[cfg(test)]
#[path = "m3u8_player_test.rs"]
mod player_tests;
#[cfg(test)]
#[path = "m3u8_player_view.rs"]
mod player_view;
#[cfg(test)]
#[path = "m3u8_uri_test.rs"]
mod uri_tests;

#[cfg(test)]
mod tests {
    use super::*;

    fn make_origin() -> ProxyOrigin {
        ProxyOrigin::new("127.0.0.1", 42_337)
    }

    fn make_session() -> SessionId {
        SessionId::new()
    }

    /// A URL the rewrite marked decides by its mark; only an unmarked
    /// one falls back to its path, and then to the lowercase `.m3u8`
    /// the segment route always matched.
    #[test]
    fn the_mark_decides_and_an_unmarked_url_goes_by_its_lowercase_path() {
        let upper = Url::parse("https://cdn.example/v/SEG001.M3U8").unwrap();
        let lower = Url::parse("https://cdn.example/v/index.m3u8").unwrap();
        assert!(names_a_playlist(Some("pl"), &upper));
        assert!(!names_a_playlist(Some("md"), &upper));
        assert!(!names_a_playlist(Some("md"), &lower));
        assert!(!names_a_playlist(None, &upper));
        assert!(names_a_playlist(None, &lower));
    }

    /// Media a media playlist names carries the media mark, whatever
    /// its path: an uppercase `.M3U8` segment, key or init object is
    /// streamed through, not parsed as a playlist.
    #[test]
    fn a_media_playlists_objects_are_marked_media() {
        let media = b"#EXTM3U\n#EXT-X-TARGETDURATION:4\n\
                      #EXT-X-KEY:METHOD=AES-128,URI=\"KEY.M3U8\"\n\
                      #EXT-X-MAP:URI=\"INIT.M3U8\"\n\
                      #EXTINF:4.0,\nSEG001.M3U8\n#EXT-X-ENDLIST\n";
        let base = Url::parse("https://cdn.example/v/index.m3u8").unwrap();
        let (origin, session, secret) = (make_origin(), make_session(), AppSecret::random());
        let out = rewrite_media(media, &base, &origin, session, &secret).unwrap();
        let marks: Vec<String> = out
            .split(['\n', '"'])
            .filter(|l| l.starts_with(&origin.base))
            .map(|l| {
                Url::parse(l)
                    .unwrap()
                    .query_pairs()
                    .find(|(k, _)| k == "k")
                    .map(|(_, v)| v.into_owned())
                    .unwrap_or_default()
            })
            .collect();
        assert_eq!(marks, vec!["md", "md", "md"], "{out}");
    }

    #[test]
    fn rewrite_master_with_relative_variants() {
        let body = b"#EXTM3U\n\
                     #EXT-X-VERSION:3\n\
                     #EXT-X-STREAM-INF:BANDWIDTH=1000000,RESOLUTION=1920x1080\n\
                     1080/index.m3u8\n\
                     #EXT-X-STREAM-INF:BANDWIDTH=600000,RESOLUTION=1280x720\n\
                     720/index.m3u8\n";
        let master_url = Url::parse("https://hianime.example/abc/master.m3u8").unwrap();
        let session = make_session();
        let secret = AppSecret::random();
        let origin = make_origin();

        let out = rewrite_master(body, &master_url, &origin, session, &secret).expect("rewrite ok");

        // Original relative URIs gone; proxy URLs present with token.
        assert!(!out.contains("1080/index.m3u8\n"));
        assert!(!out.contains("720/index.m3u8\n"));
        assert!(out.contains("http://127.0.0.1:42337/s/"));
        assert!(out.contains("/seg?u="));
        assert!(out.contains("&t="));
        // Stream-info attributes preserved.
        assert!(out.contains("BANDWIDTH=1000000"));
        assert!(out.contains("RESOLUTION=1920x1080"));
    }

    #[test]
    fn rewrite_master_is_idempotent() {
        let body = b"#EXTM3U\n\
                     #EXT-X-VERSION:3\n\
                     #EXT-X-STREAM-INF:BANDWIDTH=1000000,RESOLUTION=1920x1080\n\
                     https://upstream.example/v/1080.m3u8\n";
        let master_url = Url::parse("https://upstream.example/master.m3u8").unwrap();
        let session = make_session();
        let secret = AppSecret::random();
        let origin = make_origin();

        let first = rewrite_master(body, &master_url, &origin, session, &secret).unwrap();
        // Use the rewritten output's "master URL" for the second pass too —
        // it would still resolve correctly because the URIs are absolute.
        let second =
            rewrite_master(first.as_bytes(), &master_url, &origin, session, &secret).unwrap();
        assert_eq!(first, second, "idempotency: second rewrite is a no-op");
    }

    #[test]
    fn rewrite_media_segments_and_init() {
        let body = b"#EXTM3U\n\
                     #EXT-X-VERSION:7\n\
                     #EXT-X-TARGETDURATION:6\n\
                     #EXT-X-MEDIA-SEQUENCE:0\n\
                     #EXT-X-MAP:URI=\"init.mp4\"\n\
                     #EXTINF:6.0,\n\
                     seg0.m4s\n\
                     #EXTINF:6.0,\n\
                     seg1.m4s\n\
                     #EXT-X-ENDLIST\n";
        let media_url = Url::parse("https://upstream.example/v/1080/index.m3u8").unwrap();
        let session = make_session();
        let secret = AppSecret::random();
        let origin = make_origin();

        let out = rewrite_media(body, &media_url, &origin, session, &secret).unwrap();
        // Segment URIs gone, proxy URIs present.
        assert!(!out.contains("\nseg0.m4s\n"));
        assert!(!out.contains("\nseg1.m4s\n"));
        // Init segment also rewritten (in EXT-X-MAP).
        assert!(!out.contains("URI=\"init.mp4\""));
        // Two segments + one map = three "/seg?u=" occurrences.
        let count = out.matches("/seg?u=").count();
        assert_eq!(
            count, 3,
            "two segments + one init = three rewrites; got {count}"
        );
    }

    /// The budget keeps a player's demand from the segments it fetches:
    /// each media segment's proxied URI names the kind of stream it
    /// feeds — the player plays one of each kind at a time — and its
    /// duration, so a fetch of it says how much playback it buys. Two
    /// levels of the main stream are one stream, whatever their URLs;
    /// an audio rendition is another. An init segment or a key buys
    /// none.
    #[test]
    fn a_media_segment_names_its_stream_and_its_duration() {
        use crate::proxy::host_budget_demand::Stream;
        let body = b"#EXTM3U\n\
                     #EXT-X-TARGETDURATION:6\n\
                     #EXT-X-MAP:URI=\"init.mp4\"\n\
                     #EXTINF:5.005,\n\
                     seg0.m4s\n\
                     #EXTINF:4.5,\n\
                     seg1.m4s\n\
                     #EXT-X-ENDLIST\n";
        let session = make_session();
        let secret = AppSecret::random();
        let origin = make_origin();
        let segments = |out: &str| -> Vec<String> {
            out.lines()
                .filter(|l| l.contains("/seg?u=") && !l.starts_with('#'))
                .map(str::to_owned)
                .collect()
        };
        let high = Url::parse("https://upstream.example/v/1080/index.m3u8").unwrap();
        let low = Url::parse("https://upstream.example/v/480/index.m3u8?tok=abc").unwrap();
        let audio = Url::parse("https://upstream.example/a/en/index.m3u8").unwrap();
        let out = rewrite_media(body, &high, &origin, session, &secret).unwrap();
        let main = segments(&out);
        assert_eq!(main.len(), 2);
        assert!(main[0].ends_with("&r=main&d=5005"), "{}", main[0]);
        assert!(main[1].ends_with("&r=main&d=4500"), "{}", main[1]);
        let other_level = rewrite_media(body, &low, &origin, session, &secret).unwrap();
        assert!(segments(&other_level)[0].ends_with("&r=main&d=5005"));
        let map = out
            .lines()
            .find(|l| l.starts_with("#EXT-X-MAP"))
            .expect("map");
        assert!(!map.contains("&d=") && !map.contains("&r="), "{map}");
        let out = rewrite_media_as(body, &audio, &origin, session, &secret, Stream::Audio).unwrap();
        assert!(segments(&out)[0].ends_with("&r=audio&d=5005"));
    }

    /// The master names each playlist's kind of stream: every variant
    /// is the main stream, an `EXT-X-MEDIA` rendition the kind its type
    /// says.
    #[test]
    fn a_master_names_each_playlist_by_its_stream() {
        let body = b"#EXTM3U\n\
                     #EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID=\"aud\",NAME=\"en\",URI=\"a/en.m3u8\"\n\
                     #EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID=\"sub\",NAME=\"en\",URI=\"s/en.m3u8\"\n\
                     #EXT-X-STREAM-INF:BANDWIDTH=1000000,AUDIO=\"aud\",SUBTITLES=\"sub\"\n\
                     v/1080.m3u8\n\
                     #EXT-X-STREAM-INF:BANDWIDTH=500000,AUDIO=\"aud\",SUBTITLES=\"sub\"\n\
                     v/480.m3u8\n";
        let master_url = Url::parse("https://upstream.example/master.m3u8").unwrap();
        let out = rewrite_master(
            body,
            &master_url,
            &make_origin(),
            make_session(),
            &AppSecret::random(),
        )
        .unwrap();
        let variants: Vec<&str> = out
            .lines()
            .filter(|l| l.contains("/seg?u=") && !l.starts_with('#'))
            .collect();
        assert_eq!(variants.len(), 2);
        for v in &variants {
            assert!(v.ends_with("&k=pl&s=main"), "{v}");
        }
        let media = |kind: &str| {
            out.lines()
                .find(|l| l.starts_with("#EXT-X-MEDIA") && l.contains(kind))
                .expect("rendition")
                .to_owned()
        };
        assert!(
            media("TYPE=AUDIO").contains("&k=pl&s=audio\""),
            "{}",
            media("TYPE=AUDIO")
        );
        assert!(
            media("TYPE=SUBTITLES").contains("&k=pl&s=subs\""),
            "{}",
            media("TYPE=SUBTITLES")
        );
    }

    #[test]
    fn rewrite_uri_skips_already_proxied() {
        let session = make_session();
        let secret = AppSecret::random();
        let origin = make_origin();
        let already = "http://127.0.0.1:42337/s/abc/seg?u=xxx&t=yyy";
        let url = Url::parse(already).unwrap();
        let s = build_proxy_uri(&url, &origin, session, &secret, Kind::Media);
        assert_eq!(s, already, "URIs already on the proxy origin pass through");
    }

    #[test]
    fn resolve_relative_against_base() {
        let base = Url::parse("https://example.com/a/b/master.m3u8").unwrap();
        let r = resolve(&base, "1080/index.m3u8").unwrap();
        assert_eq!(r.as_str(), "https://example.com/a/b/1080/index.m3u8");
        let abs = resolve(&base, "https://other.example/x.m3u8").unwrap();
        assert_eq!(abs.as_str(), "https://other.example/x.m3u8");
    }

    proptest::proptest! {
        // Whatever a variant's path is called, the master rewrite marks
        // it a playlist and the segment route reads the mark; a media
        // playlist's segments go unmarked and count as playlists only
        // when their path ends in `.m3u8`, in any case.
        #[test]
        fn a_masters_renditions_are_playlists_whatever_their_path(
            name in "[A-Za-z0-9_-]{1,12}",
            ext in proptest::option::of("(m3u8|M3U8|M3u8|ts|m4s|mp4|php)"),
            query in proptest::option::of("[a-z]{1,4}=[0-9]{1,4}"),
        ) {
            let mut uri = name.clone();
            if let Some(ext) = &ext {
                uri = format!("{uri}.{ext}");
            }
            if let Some(query) = &query {
                uri = format!("{uri}?{query}");
            }
            let master = format!("#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1\n{uri}\n");
            let media = format!("#EXTM3U\n#EXT-X-TARGETDURATION:4\n#EXTINF:4.0,\n{uri}\n#EXT-X-ENDLIST\n");
            let base = Url::parse("https://cdn.example/v/master.m3u8").unwrap();
            let (origin, session, secret) = (make_origin(), make_session(), AppSecret::random());
            let kinds = |out: &str| -> Vec<bool> {
                out.lines()
                    .filter(|l| l.starts_with(&origin.base))
                    .map(|l| {
                        let url = Url::parse(l).unwrap();
                        let k = url.query_pairs().find(|(k, _)| k == "k").map(|(_, v)| v.into_owned());
                        names_a_playlist(k.as_deref(), &base.join(&uri).unwrap())
                    })
                    .collect()
            };
            let rewritten = rewrite_master(master.as_bytes(), &base, &origin, session, &secret).unwrap();
            proptest::prop_assert_eq!(kinds(&rewritten), vec![true]);
            // What a media playlist names is media, a key or an init
            // segment, whatever its path says.
            let rewritten = rewrite_media(media.as_bytes(), &base, &origin, session, &secret).unwrap();
            proptest::prop_assert_eq!(kinds(&rewritten), vec![false]);
        }

        // Idempotency property for the master playlist rewrite. The
        // hand-coded test above pins one input; this fuzzes over an
        // arbitrary mix of variant counts + URI shapes so a future
        // bug that survives the first pass but reorders / corrupts
        // on the second is caught.
        //
        // Why it matters: hls.js reloads the master playlist on
        // quality switches and on some recoverable errors. A
        // non-idempotent rewrite would break the second load with
        // "URL already proxied" double-encoding.
        #[test]
        fn rewrite_master_idempotent_for_arbitrary_variant_counts(
            count in 1usize..8,
            bandwidths in proptest::collection::vec(100_000u32..=10_000_000u32, 1..8),
        ) {
            let mut body = String::from("#EXTM3U\n#EXT-X-VERSION:3\n");
            for (i, bw) in bandwidths.iter().take(count).enumerate() {
                body.push_str(&format!(
                    "#EXT-X-STREAM-INF:BANDWIDTH={bw},RESOLUTION=1920x1080\n\
                     v/{i}/index.m3u8\n"
                ));
            }
            let master_url = Url::parse("https://upstream.example/master.m3u8").unwrap();
            let session = make_session();
            let secret = AppSecret::random();
            let origin = make_origin();

            let first = rewrite_master(
                body.as_bytes(),
                &master_url,
                &origin,
                session,
                &secret,
            )
            .expect("first pass");
            let second = rewrite_master(
                first.as_bytes(),
                &master_url,
                &origin,
                session,
                &secret,
            )
            .expect("second pass");
            proptest::prop_assert_eq!(
                &first,
                &second,
                "rewrite must be idempotent — second pass on already-rewritten manifest is a no-op"
            );
            // Every rewritten variant URI lives on the proxy origin.
            // A URL leaking the upstream host through to the renderer
            // would defeat the proxy's purpose (CORS / Referer
            // injection happens server-side only).
            for line in first.lines().filter(|l| !l.starts_with('#') && !l.is_empty()) {
                proptest::prop_assert!(
                    line.starts_with("http://127.0.0.1:42337/"),
                    "variant URI escaped the proxy origin: {line:?}"
                );
            }
        }

        // Same idempotency property, this time on media playlists
        // (segment + init + key URIs all flow through `build_proxy_uri`).
        #[test]
        fn rewrite_media_idempotent_for_arbitrary_segment_counts(
            count in 1usize..16,
        ) {
            let mut body = String::from(
                "#EXTM3U\n\
                 #EXT-X-VERSION:7\n\
                 #EXT-X-TARGETDURATION:6\n\
                 #EXT-X-MEDIA-SEQUENCE:0\n\
                 #EXT-X-MAP:URI=\"init.mp4\"\n",
            );
            for i in 0..count {
                body.push_str(&format!(
                    "#EXTINF:6.0,\n\
                     seg{i}.m4s\n"
                ));
            }
            body.push_str("#EXT-X-ENDLIST\n");

            let media_url = Url::parse("https://upstream.example/v/1080/index.m3u8").unwrap();
            let session = make_session();
            let secret = AppSecret::random();
            let origin = make_origin();

            let first = rewrite_media(
                body.as_bytes(),
                &media_url,
                &origin,
                session,
                &secret,
            )
            .expect("first pass");
            let second = rewrite_media(
                first.as_bytes(),
                &media_url,
                &origin,
                session,
                &secret,
            )
            .expect("second pass");
            proptest::prop_assert_eq!(&first, &second, "media rewrite must be idempotent");
            // Every segment / init / key URI lives on the proxy origin.
            // EXT-X-MAP's URI is in an attribute, hence the "
            // -delimited" shape; segment lines are bare.
            for line in first.lines() {
                if line.starts_with('#') {
                    if let Some(uri_start) = line.find("URI=\"") {
                        let after = &line[uri_start + 5..];
                        if let Some(end) = after.find('"') {
                            let uri = &after[..end];
                            proptest::prop_assert!(
                                uri.starts_with("http://127.0.0.1:42337/"),
                                "EXT-X-MAP URI escaped the proxy: {uri:?}"
                            );
                        }
                    }
                } else if !line.is_empty() {
                    proptest::prop_assert!(
                        line.starts_with("http://127.0.0.1:42337/"),
                        "segment URI escaped the proxy: {line:?}"
                    );
                }
            }
        }
    }
}

#[cfg(test)]
#[path = "m3u8_audio_test.rs"]
mod audio_tests;
