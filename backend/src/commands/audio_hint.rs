//! The audio a handoff or a download tool starts on.
//!
//! The built-in player reads its master through the proxy, which
//! marks the rendition the play's mode asks for the default
//! ([`crate::scraper::audio_track`]). An external player, Syncplay and
//! a download tool read the upstream master themselves, so the backend
//! reads it once first, the way the proxy does, and tells the tool the
//! language to start on in the tool's own flag.

use crate::proxy::host_budget::HostBudget;
use crate::proxy::upstream::Admission;
use crate::scraper::audio_track::AudioHint;

/// The most of a body the read takes: a master is a few kilobytes.
pub(crate) const AUDIO_HINT_BODY_CAP: usize = 1 << 20;

/// How long the read may take. The master is one small playlist the
/// tool is about to fetch itself; past this the tool starts as it
/// would have without the hint.
pub(crate) const AUDIO_HINT_DEADLINE: std::time::Duration = std::time::Duration::from_secs(5);

/// The hint for a play in `mode` of the master at `url`: read with
/// `referer` at `admission`, under [`AUDIO_HINT_DEADLINE`]. `None` when
/// the mode asks for no audio, the URL is not one, the read fails or
/// times out, or the master gives the rule nothing to say — every case
/// in which the tool starts on the master's own default, as before.
pub(crate) async fn audio_hint(
    client: &reqwest::Client,
    budget: &HostBudget,
    admission: Admission,
    url: &str,
    referer: Option<&str>,
    mode: &str,
) -> Option<AudioHint> {
    let wanted = crate::scraper::audio_track::Wanted::for_mode(mode)?;
    let body = read_master(client, budget, admission, url, referer).await?;
    crate::scraper::audio_track::hint(&body, wanted)
}

/// The master at `url` as the player reads it
/// ([`crate::proxy::m3u8::as_the_player_reads`]): read with `referer`
/// at `admission`, under [`AUDIO_HINT_DEADLINE`] and
/// [`AUDIO_HINT_BODY_CAP`]. `None` when the URL is not one, or the
/// read fails, times out or runs past the cap.
pub(crate) async fn read_master(
    client: &reqwest::Client,
    budget: &HostBudget,
    admission: Admission,
    url: &str,
    referer: Option<&str>,
) -> Option<Vec<u8>> {
    let url = url::Url::parse(url).ok()?;
    let read = read_capped(client, budget, admission, &url, referer);
    let (body, served_from) = tokio::time::timeout(AUDIO_HINT_DEADLINE, read)
        .await
        .ok()??;
    Some(crate::proxy::m3u8::as_the_player_reads(&body, &served_from))
}

/// The body at `url` and where it was served from, when it answers 2xx
/// within [`AUDIO_HINT_BODY_CAP`].
async fn read_capped(
    client: &reqwest::Client,
    budget: &HostBudget,
    admission: Admission,
    url: &url::Url,
    referer: Option<&str>,
) -> Option<(bytes::Bytes, url::Url)> {
    use reqwest::header::{HeaderMap, HeaderValue, REFERER, USER_AGENT};
    let mut headers = HeaderMap::new();
    if let Some(v) = referer.and_then(crate::proxy::upstream::referer_header) {
        headers.insert(REFERER, v);
    }
    headers.insert(
        USER_AGENT,
        HeaderValue::from_static(crate::proxy::upstream::UA),
    );
    let resp = crate::proxy::upstream::send_paced_as(
        client,
        budget,
        admission,
        reqwest::Method::GET,
        url,
        headers,
    )
    .await
    .ok()?;
    if !resp.status().is_success() {
        return None;
    }
    let served_from = resp.url().clone();
    match crate::proxy::upstream::read_body_capped(resp, AUDIO_HINT_BODY_CAP).await {
        Ok(crate::proxy::upstream::CappedBody::Whole(body)) => Some((body, served_from)),
        _ => None,
    }
}

#[cfg(test)]
#[path = "audio_hint_test.rs"]
mod tests;
