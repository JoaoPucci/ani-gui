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

/// How long the read may take. The master is one small playlist the
/// tool is about to fetch itself; past this the tool starts as it
/// would have without the hint.
/// The most of a body the read takes: a master is a few kilobytes.
pub(crate) const AUDIO_HINT_BODY_CAP: usize = 1 << 20;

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
    let url = url::Url::parse(url).ok()?;
    let read =
        crate::proxy::upstream::fetch_text(client, budget, admission, &url, referer.unwrap_or(""));
    let (body, _, _) = tokio::time::timeout(AUDIO_HINT_DEADLINE, read)
        .await
        .ok()?
        .ok()?;
    crate::scraper::audio_track::hint(&body, wanted)
}

#[cfg(test)]
#[path = "audio_hint_test.rs"]
mod tests;
