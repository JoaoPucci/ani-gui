//! One episode's transfer into its place: the stream handed to the
//! download tool, its subtitle tracks fetched beside it, paced
//! against playback the proxy is serving. The single download, each
//! episode of a range, and the video sources' downloads all end here.

use crate::app::AppState;
use crate::error::Result;
use crate::scraper::provider::StreamSource;

use super::download::DownloadProgress;
use super::download_place::EpisodePlace;

/// How long one episode's transfer may take: a guard on a hung tool.
const TRANSFER_DEADLINE: std::time::Duration = std::time::Duration::from_secs(60 * 60);

/// What is at an episode's name once its transfer ends.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Landed {
    /// What the transfer fetched, or nothing when the tool wrote
    /// nothing.
    Fetched,
    /// A file found there, before the transfer or as it published,
    /// which stays: what the transfer fetched is not what is kept.
    AlreadyHere,
}

/// Transfer `source` to `place` at `quality` in `mode`, reporting each
/// line of the tool's output to `on_progress`, and say what is at the
/// episode's name once it ends. `root` is the download folder the user
/// chose, which `place` is in.
///
/// # Errors
/// What the transfer failed with.
#[allow(clippy::too_many_arguments)]
pub(crate) async fn transfer_episode<F>(
    state: &AppState,
    source: &StreamSource,
    place: &EpisodePlace,
    quality: &str,
    path_env: &str,
    mode: &str,
    root: &std::path::Path,
    on_progress: &mut F,
) -> Result<Landed>
where
    F: FnMut(DownloadProgress) + Send,
{
    // The sidecars are fetched beside the transfer, while their
    // signed URLs are as fresh as the stream's. The transfer yields
    // to playback the proxy is serving.
    let is_live = || {
        state
            .sessions
            .playback_live(super::download_pacing::PLAYBACK_LIVE_WINDOW)
    };
    // The relay opens the first time a paced run asks for it and
    // closes when the transfer is done with it.
    let download_relay = super::download::DownloadRelay::new(state, source);
    let relay = || download_relay.url();
    // The transfer says when the file at the name was found there
    // ([`super::download::ALREADY_HERE`]), whichever way it found it.
    let mut found = false;
    let pacing = super::download_pacing::Pacing::new(
        &is_live,
        super::download_pacing::PACING_POLL,
        &super::download_pacing::PACED_LANE,
    )
    .woken_by(state.sessions.media_noted())
    .charged_to(&state.host_budget)
    .with_relay(&relay);
    super::download_transfer::transfer_with_sidecars(
        &state.proxy_http,
        &state.host_budget,
        source,
        &place.dir,
        &place.stem,
        Some(quality),
        path_env,
        TRANSFER_DEADLINE,
        &mut |line| {
            found |= line == super::download::ALREADY_HERE;
            super::download_tool_output::log_progress_line(line);
            on_progress(DownloadProgress {
                line: line.to_string(),
            });
        },
        &pacing,
        mode,
        Some(root),
    )
    .await?;
    Ok(if found {
        Landed::AlreadyHere
    } else {
        Landed::Fetched
    })
}
