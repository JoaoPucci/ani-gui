//! The transfer and its sidecars, together.
//!
//! A provider's subtitle URLs are signed like its stream and expire
//! on their own, and a transfer can run for an hour. Fetched after
//! it, every track of a long download could be refused, and the
//! episode would land without the subtitles it was resolved with.
//! So the sidecar phase starts with the transfer, while the URLs
//! are as fresh as the stream's, and the two run side by side, each
//! under its own bound: the tool's deadline, and the phase's. Both
//! downloads — the single episode and each episode of a range —
//! come through here, so they share the one ordering.
//!
//! A track that arrives is staged, not published: it waits in its
//! scratch, and takes its name only once the episode is at its own.
//! A sidecar beside no media would be one the next attempt keeps as
//! the user's own — a file with bytes at the name is never replaced
//! — so a transfer that fails, or ends cleanly with nothing written,
//! drops every staged track with its scratch, and the names stay
//! free for the retry.

use super::download::{SidecarClaim, Transferred};
use crate::error::Result;
use crate::scraper::provider::StreamSource;
use std::path::{Path, PathBuf};

/// Run the download tool on `source` and fetch its sidecar tracks
/// beside it, returning the sidecar paths written. A transfer that
/// fails ends the phase: the error surfaces without waiting on a
/// track that is stalling, and every track staged so far is dropped
/// with its scratch, the names untaken. A transfer that finishes
/// first waits for the tracks still in flight, under the phase's
/// own deadline, and then the staged tracks are installed at their
/// names — when the episode is at its own. A tool that exited
/// cleanly having written nothing is not a failed transfer, and not
/// one with an episode to sit beside either: the staged tracks drop
/// the same way, and nothing is reported written.
///
/// `mode` is the download's: the tools are told the audio a play in it
/// starts on ([`super::audio_hint`]), read from the master before the
/// tool starts.
///
/// `dest` is created first when it is not there — a show's folder
/// inside the chosen one, on the show's first download — and a folder
/// that cannot be made is [`crate::error::AniError::Io`], before
/// anything is fetched.
///
/// `root` is the download folder the user chose, which `dest` is in:
/// the highest folder a transfer's unfinished files may go in
/// ([`super::download::work_folder`]).
#[allow(clippy::too_many_arguments)]
pub(crate) async fn transfer_with_sidecars<F>(
    client: &reqwest::Client,
    budget: &crate::proxy::host_budget::HostBudget,
    source: &StreamSource,
    dest: &Path,
    file_stem: &str,
    quality: Option<&str>,
    path_env: &str,
    timeout: std::time::Duration,
    on_line: &mut F,
    pacing: &super::download_pacing::Pacing<'_>,
    mode: &str,
    root: Option<&Path>,
) -> Result<Vec<PathBuf>>
where
    F: FnMut(&str) + Send,
{
    std::fs::create_dir_all(dest).map_err(|_| crate::error::AniError::Io)?;
    // The tracks are paced with the transfer. Whether playback is live
    // is read once, as the phase starts, for the phase's concurrency
    // and deadline: one at a time under a deadline long enough for a
    // listing at the cap to take its tokens that way, or four at a
    // time for the phase's minute. Each fetch also asks the gate, so
    // once playback is live every download's tracks share one lane
    // to the host, whatever the phase chose.
    let live = pacing.is_live();
    let gate = pacing.sidecar_gate();
    let mut sidecars = std::pin::pin!(super::download::stage_sidecar_subtitles_with(
        client,
        budget,
        &gate,
        &source.subtitles,
        source.referer.as_deref(),
        dest,
        file_stem,
        super::download_pacing::sidecar_phase_deadline(live, source.subtitles.len()),
        super::download_pacing::sidecar_concurrency(live),
    ));
    // The tools read the master themselves, past the proxy's rewrite,
    // so they are told the audio to start on, and the ffmpeg fallback
    // which variants a set quality leaves out — from one read of it,
    // as background traffic like the transfer's own. Whether yt-dlp
    // fetches the audio apart from the video is not this read's to
    // say: the source carries it from the resolve, whose fetch of the
    // master validated it, so a read that fails here cannot change it.
    let selection = tool_selection(client, budget, source, quality, mode).await;
    let mut transfer = std::pin::pin!(super::download::spawn_download_tool_for(
        source, dest, file_stem, quality, path_env, timeout, on_line, pacing, &selection, root,
    ));
    let mut staged = None;
    let transferred = loop {
        tokio::select! {
            outcome = &mut transfer => break outcome,
            claims = &mut sidecars, if staged.is_none() => staged = Some(claims),
        }
    };
    // A failure returns here, and the staged claims — held in
    // `staged` or still inside the phase — drop with their scratches.
    // So do they when the tool wrote nothing: there is no episode
    // for a sidecar to sit beside.
    if transferred? == Transferred::Nothing {
        return Ok(Vec::new());
    }
    let staged = match staged {
        Some(claims) => claims,
        None => sidecars.await,
    };
    Ok(install_staged(staged))
}

/// What the tools are told about `source`'s master for a download in
/// `mode` at `quality` ([`super::audio_hint`], [`super::download_audio`]):
/// nothing, without a read, when neither the mode nor the quality asks
/// for a choice, and nothing when the read fails or runs past its
/// bound — the tools then start on the audio they choose, and the
/// fallback takes every variant into its choice.
async fn tool_selection(
    client: &reqwest::Client,
    budget: &crate::proxy::host_budget::HostBudget,
    source: &StreamSource,
    quality: Option<&str>,
    mode: &str,
) -> super::download_audio::ToolSelection {
    let wanted = crate::scraper::audio_track::Wanted::for_mode(mode);
    if wanted.is_none() && matches!(quality, None | Some("best")) {
        return super::download_audio::ToolSelection::default();
    }
    let Some(master) = super::audio_hint::read_master(
        client,
        budget,
        crate::proxy::upstream::Admission::Background,
        &source.master_url,
        source.referer.as_deref(),
    )
    .await
    else {
        return super::download_audio::ToolSelection::default();
    };
    super::download_audio::ToolSelection {
        audio: wanted.and_then(|w| crate::scraper::audio_track::hint(&master, w)),
        video_discards: super::download_audio::other_variant_bitrates(&master, quality),
    }
}

/// Install every staged track at its name, in the order given, and
/// return the names filled. A name taken since the claim is the
/// user's and the track is dropped with its scratch; an install that
/// fails otherwise is logged and skipped, since the episode is
/// delivered and that is the transfer.
pub(crate) fn install_staged(mut staged: Vec<SidecarClaim>) -> Vec<PathBuf> {
    let mut written = Vec::with_capacity(staged.len());
    // The claims outlive their installs: each stays its scratch's
    // guard until the scratch is provably gone, and one whose alias
    // the install could not remove gets its retry when the whole
    // batch is dropped at the end.
    for claim in &mut staged {
        let path = claim.target().to_path_buf();
        match claim.install() {
            Ok(()) => written.push(path),
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {
                tracing::info!(path = %path.display(), "download: subtitle already present, kept");
            }
            Err(e) => {
                tracing::warn!(path = %path.display(), error = %e, "download: subtitle write failed");
            }
        }
    }
    written
}

// The transfer cases drive stub tools staged as shell scripts, which
// only a unix runner spawns; the module is unix-only, like the
// external-player and Syncplay cases beside it, so the other packaged
// platform compiles neither the cases nor the helpers only they use.
#[cfg(all(test, unix))]
#[path = "download_transfer_test.rs"]
mod tests;
