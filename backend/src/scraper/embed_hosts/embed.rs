//! The embed page's payload: `window.__P` carries the player's JSON,
//! XOR'd under a fixed key and base64'd. The key spells its own
//! version, so a rotation shows up here first.

use base64::Engine as _;
use serde::Deserialize;

use crate::error::{AniError, Result};
use crate::scraper::provider::{SubtitleTrack, SUBTITLE_URL_CAP};

/// The XOR key the embed pages use. Versioned in the value itself.
const EMBED_KEY: &[u8] = b"otaku-embed-v1";

/// The wire shape of a listed track — `src` where the neutral type
/// says `url`.
#[derive(Deserialize)]
struct WireTrack {
    lang: String,
    label: String,
    #[serde(default)]
    default: bool,
    src: String,
}

/// The wire shape of the payload.
#[derive(Deserialize)]
struct WirePayload {
    src: String,
    #[serde(default, deserialize_with = "readable_tracks")]
    subtitles: Vec<WireTrack>,
}

/// What the embed page carries that playback needs.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EmbedPayload {
    /// The master-playlist URL.
    pub src: String,
    /// Sidecar subtitle tracks, outside the playlist. Only the rows
    /// the client can read, in the page's order; the field being
    /// `null`, absent, not a list, or holding rows in another shape
    /// costs those rows and nothing else — the stream is the episode,
    /// the tracks are a nicety, and a host is not skipped over them.
    pub subtitles: Vec<SubtitleTrack>,
}

/// The subtitle rows the client reads, out of whatever the page put
/// in the field. Anything that is not a list yields no tracks; a row
/// that is not an object, or not a track in the known shape, is
/// dropped — a list positionally shaped like a track included, which
/// serde would otherwise read into the struct.
fn readable_tracks<'de, D>(deserializer: D) -> std::result::Result<Vec<WireTrack>, D::Error>
where
    D: serde::Deserializer<'de>,
{
    let listed = Option::<serde_json::Value>::deserialize(deserializer)?;
    let Some(serde_json::Value::Array(rows)) = listed else {
        return Ok(Vec::new());
    };
    Ok(rows
        .into_iter()
        .filter(serde_json::Value::is_object)
        .filter_map(|row| serde_json::from_value(row).ok())
        .collect())
}

/// Decode the payload out of an embed page. A page without the
/// marker carries no playlist — the answered "nothing here". A page
/// whose marker is present but whose blob the key does not open, or
/// whose plaintext is not the payload, or whose source is not an
/// absolute http(s) URL the transport can fetch, is the host having
/// changed — the versioned key rotated, the shape moved, the source
/// written some other way — and that is a parse failure, never an
/// episode without a stream.
///
/// # Errors
/// [`AniError::NoResults`] without the marker,
/// [`AniError::ParseFailed`] when the blob does not decode to a
/// payload with a fetchable source.
pub fn decode_embed(html: &str) -> Result<EmbedPayload> {
    if !html.contains("window.__P") {
        return Err(AniError::NoResults);
    }
    let undecodable = |what: &str| AniError::ParseFailed {
        detail: format!("zokoanime embed payload: {what}"),
    };
    // The page carries the payload; only the one assignment form the
    // parser knows is extractable from it.
    let (_, rest) = html
        .split_once("window.__P=\"")
        .ok_or_else(|| undecodable("assignment in an unsupported form"))?;
    let blob = rest
        .split('"')
        .next()
        .ok_or_else(|| undecodable("unterminated blob"))?;
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(blob)
        .map_err(|_| undecodable("blob is not base64"))?;
    let plain: Vec<u8> = bytes
        .iter()
        .enumerate()
        .map(|(i, b)| b ^ EMBED_KEY[i % EMBED_KEY.len()])
        .collect();
    let wire: WirePayload =
        serde_json::from_slice(&plain).map_err(|_| undecodable("plaintext is not the payload"))?;
    if !is_fetchable(&wire.src) {
        return Err(undecodable("source is not an absolute http(s) URL"));
    }
    // A track's source is held to the stream's rule, dropping the row
    // rather than the page: the page carries no base to resolve a
    // relative source against, and a source under another scheme is
    // nothing the transport fetches, so such a row would only ride
    // into the proxy, the hand-offs and the cache row as a track that
    // never loads. A source longer than any a CDN signs is dropped
    // the same way ([`SUBTITLE_URL_CAP`]): the hand-offs put track
    // URLs on the player's command line, and one such row would take
    // the room of several others there.
    Ok(EmbedPayload {
        src: wire.src,
        subtitles: wire
            .subtitles
            .into_iter()
            .filter(|t| {
                let fetchable = is_fetchable(&t.src);
                if !fetchable {
                    tracing::debug!(lang = %t.lang, src = %t.src, "zokoanime embed: subtitle source not fetchable, row dropped");
                    return false;
                }
                let bounded = t.src.len() <= SUBTITLE_URL_CAP;
                if !bounded {
                    tracing::debug!(lang = %t.lang, len = t.src.len(), "zokoanime embed: subtitle source longer than any a CDN signs, row dropped");
                }
                bounded
            })
            .map(|t| SubtitleTrack {
                lang: crate::scraper::subtitle_language::listed_tag(&t.lang, &t.label),
                label: t.label,
                default: t.default,
                url: t.src,
            })
            .collect(),
    })
}

/// Whether `html` is the embed host's own not-found page: zokoanime's
/// answer for an episode it has nothing for, served with HTTP 200 —
/// an error card whose code reads 404 and no player payload. The host
/// is answering, in its body, what a 404 status would have said, so
/// the client reads it as that status and not as a page it does not
/// recognise. The card's code is the one mark looked for: the page
/// carries no payload marker (or [`decode_embed`] would have read
/// it) and its prose may be reworded, but the code is what the card
/// is for. A page without the card and without a payload is still a
/// page the client does not recognise.
#[must_use]
pub fn is_not_found_page(html: &str) -> bool {
    html.contains(r#"class="code">404<"#)
}

/// Whether the transport can fetch `src`: an absolute URL under
/// http or https, nothing else.
fn is_fetchable(src: &str) -> bool {
    url::Url::parse(src).is_ok_and(|u| matches!(u.scheme(), "http" | "https"))
}

/// The origin the CDN wants as `Referer` on every playlist fetch:
/// the embed host's, with a trailing slash as the browser sends it.
#[must_use]
pub fn embed_origin(embed_url: &str) -> Option<String> {
    let parsed = url::Url::parse(embed_url).ok()?;
    if !matches!(parsed.scheme(), "http" | "https") {
        return None;
    }
    Some(format!("{}/", parsed.origin().ascii_serialization()))
}

#[cfg(test)]
#[path = "embed_test.rs"]
mod tests;

#[cfg(test)]
#[path = "embed_prop_test.rs"]
mod prop_tests;
