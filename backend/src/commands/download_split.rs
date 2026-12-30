//! A yt-dlp download of a master whose audio sits in renditions of its
//! own: the video and the chosen audio fetched as two parts, and joined
//! by ffmpeg into one file holding exactly that audio.
//!
//! yt-dlp cannot be trusted to join them itself. A master whose
//! variants list no `CODECS` leaves it unsure whether a variant carries
//! audio, so it marks the variant's audio codec unknown: a format such
//! as `bv*+ba[language=en]` then downloads the variant alone, silent,
//! and asked to keep both streams (`--audio-multistreams`) its merger
//! maps the "unknown" audio of the variant and fails with no file
//! written. Fetched apart (`-f "bv*,ba[language=en]"`), each part is
//! one format and needs no merge from yt-dlp; ffmpeg then maps the
//! video of the first and the audio of the second, so the file holds
//! the chosen audio and no other. A master whose variants do list their
//! codecs takes the same path, so there is one way such a master is
//! downloaded.
//!
//! The parts are named by the app, not after yt-dlp's format ids, which
//! carry whatever a host wrote and may hold characters a Windows name
//! cannot: `<scratch>.1.mp4` and `<scratch>.2.mp4`, numbered by yt-dlp's
//! `autonumber` in the order the format asks for them, video first.
//! Every name either part derives — its `.part`, a `.part-FragN` per
//! fragment in flight, its `.ytdl` — begins with the scratch's own name,
//! so the scratch's guard sweeps them with it
//! ([`super::scratch::Scratch::discard`]): on a cancel, on a failure
//! before the ffmpeg fallback starts, and with the download's hold when
//! it ends. The joined file is written at the scratch's own name and
//! published from there, so the episode's name holds nothing until the
//! join has succeeded.

use super::{finish, run_tool, scratch::Scratch, tool_lost, ToolEnd, Transferred};
use crate::error::{AniError, Result};
use crate::scraper::audio_track::AudioHint;
use std::ffi::OsString;
use std::path::{Path, PathBuf};

/// The video part, which the format asks for first.
pub(super) const VIDEO: u32 = 1;
/// The audio part, which the format asks for second.
pub(super) const AUDIO: u32 = 2;

/// A download that goes through the split: what the join needs, settled
/// before yt-dlp starts.
#[derive(Debug)]
pub(super) struct Plan {
    /// The ffmpeg that joins the parts.
    pub(super) ffmpeg: PathBuf,
    /// The PATH the join runs with: the one yt-dlp runs with.
    pub(super) child_path: Option<OsString>,
    /// The audio the download keeps, which the joined file is tagged
    /// with when it is certain.
    pub(super) audio: Option<AudioHint>,
}

/// The plan for a yt-dlp download of a master with `separate_audio` in
/// the language of `audio`, joined by `ffmpeg`; `None` for any other
/// master, which keeps the one-file path.
///
/// # Errors
/// [`AniError::FfmpegMissing`] for a master with separate audio and no
/// ffmpeg: nothing could join its parts, and yt-dlp alone downloads such
/// a master without its sound.
pub(super) fn plan(
    separate_audio: bool,
    audio: Option<&AudioHint>,
    ffmpeg: Option<&Path>,
    child_path: Option<&std::ffi::OsStr>,
) -> Result<Option<Plan>> {
    if !separate_audio {
        return Ok(None);
    }
    let ffmpeg = ffmpeg.ok_or(AniError::FfmpegMissing)?;
    Ok(Some(Plan {
        ffmpeg: ffmpeg.to_path_buf(),
        child_path: child_path.map(std::ffi::OsStr::to_os_string),
        audio: audio.cloned(),
    }))
}

/// yt-dlp's format for a split download: the best video, then the
/// audio rendition in the hinted language, as two downloads; without a
/// hint, the audio yt-dlp would choose itself. When no rendition carries
/// the language, yt-dlp downloads the video alone and exits cleanly,
/// which [`exited`] reads as the language not being there.
#[must_use]
pub(super) fn ytdlp_format(audio: Option<&AudioHint>) -> Vec<String> {
    let audio = audio.map_or_else(
        || "ba".to_string(),
        |hint| format!("ba[language={}]", hint.language),
    );
    vec!["-f".to_string(), format!("bv*,{audio}")]
}

/// The format a yt-dlp run is given: the split's under `plan`, the
/// one-file path's otherwise ([`super::super::download_audio::ytdlp_format`]).
#[must_use]
pub(super) fn format(plan: Option<&Plan>, audio: Option<&AudioHint>) -> Vec<String> {
    match plan {
        Some(_) => ytdlp_format(audio),
        None => super::super::download_audio::ytdlp_format(audio),
    }
}

/// yt-dlp's output template for a split download writing beside
/// `scratch`: the scratch's own path, every `%` in it doubled so yt-dlp
/// reads it as written, then the part's number and `.mp4`.
#[must_use]
pub(super) fn output_template(scratch: &Path) -> PathBuf {
    let mut template = escaped(scratch.as_os_str());
    template.push(".%(autonumber)d.mp4");
    PathBuf::from(template)
}

/// What a yt-dlp run writes to: the template under `plan`, `scratch`
/// otherwise.
#[must_use]
pub(super) fn output(plan: Option<&Plan>, scratch: &Path) -> PathBuf {
    match plan {
        Some(_) => output_template(scratch),
        None => scratch.to_path_buf(),
    }
}

/// `path` with every `%` doubled: the form an output template writes a
/// literal `%` in.
#[cfg(unix)]
fn escaped(path: &std::ffi::OsStr) -> OsString {
    use std::os::unix::ffi::{OsStrExt, OsStringExt};
    OsString::from_vec(doubled(path.as_bytes(), b'%'))
}

/// `path` with every `%` doubled: the form an output template writes a
/// literal `%` in.
#[cfg(windows)]
fn escaped(path: &std::ffi::OsStr) -> OsString {
    use std::os::windows::ffi::{OsStrExt, OsStringExt};
    let wide: Vec<u16> = path.encode_wide().collect();
    OsString::from_wide(&doubled(&wide, u16::from(b'%')))
}

/// `units` with every `mark` in them doubled.
fn doubled<T: Copy + PartialEq>(units: &[T], mark: T) -> Vec<T> {
    let mut out = Vec::with_capacity(units.len());
    for &u in units {
        out.push(u);
        if u == mark {
            out.push(mark);
        }
    }
    out
}

/// Where part `n` of a split download beside `scratch` is, once whole.
#[must_use]
pub(super) fn part(scratch: &Path, n: u32) -> PathBuf {
    let mut name = scratch.as_os_str().to_os_string();
    name.push(format!(".{n}.mp4"));
    PathBuf::from(name)
}

/// The names in `scratch`'s folder that belong to its parts: those that
/// begin with the scratch's name and a dot.
fn part_entries(scratch: &Path) -> Vec<(String, std::fs::Metadata)> {
    let (Some(dir), Some(name)) = (scratch.parent(), scratch.file_name()) else {
        return Vec::new();
    };
    let prefix = format!("{}.", name.to_string_lossy());
    let Ok(entries) = std::fs::read_dir(dir) else {
        return Vec::new();
    };
    entries
        .filter_map(std::result::Result::ok)
        .filter_map(|e| {
            let name = e.file_name().to_string_lossy().into_owned();
            let meta = e.metadata().ok()?;
            name.starts_with(&prefix).then_some((name, meta))
        })
        .collect()
}

/// What a split run resumes from: the partial files its parts left —
/// the part in flight's `.part` and the partials of its fragments in
/// flight — as the bytes the first format the run reports a count for
/// starts from. A part already whole reports no count when yt-dlp
/// finds it again, and only one part is ever in flight, since yt-dlp
/// fetches them one after the other.
#[must_use]
pub(super) fn resumed(scratch: &Path) -> crate::commands::download_progress::Resumed {
    let whole = part_entries(scratch)
        .iter()
        .filter(|(name, _)| name.ends_with(".part"))
        .map(|(_, meta)| meta.len())
        .sum();
    crate::commands::download_progress::Resumed {
        whole,
        formats: std::collections::HashMap::new(),
    }
}

/// What a yt-dlp run resumes from: the split's partials under `plan`,
/// the one-file path's otherwise ([`super::resumed_partials`]).
#[must_use]
pub(super) fn resumed_for(
    plan: Option<&Plan>,
    scratch: &Path,
) -> crate::commands::download_progress::Resumed {
    match plan {
        Some(_) => resumed(scratch),
        None => super::resumed_partials(scratch),
    }
}

/// Whether part `n` beside `scratch` is a whole file with bytes in it.
fn is_whole(scratch: &Path, n: u32) -> bool {
    std::fs::symlink_metadata(part(scratch, n)).is_ok_and(|m| m.is_file() && m.len() > 0)
}

/// Whether both parts beside `scratch` are whole and nothing of either
/// is still in flight — no partial, fragment, resume state or repair of
/// yt-dlp's beside them: a run taken down then has nothing left to
/// fetch, and the download goes straight to the join.
#[must_use]
pub(super) fn fetched(plan: Option<&Plan>, scratch: &Path) -> bool {
    plan.is_some()
        && is_whole(scratch, VIDEO)
        && is_whole(scratch, AUDIO)
        && part_entries(scratch).len() == 2
}

/// ffmpeg's arguments for joining the parts beside `scratch` into it:
/// the first part's video and the second's audio, each copied, and
/// nothing else — the audio tagged with the hinted language only when
/// it is certain ([`super::super::download_audio::ffmpeg_language_tag`]).
/// No progress is asked for: the join reads and writes this machine's
/// disk, and its speed is not the download's.
#[must_use]
pub(super) fn join_args(scratch: &Path, audio: Option<&AudioHint>) -> Vec<OsString> {
    let mut args: Vec<OsString> = ["-y", "-loglevel", "error", "-nostats", "-i"]
        .iter()
        .map(OsString::from)
        .collect();
    args.push(part(scratch, VIDEO).into_os_string());
    args.push("-i".into());
    args.push(part(scratch, AUDIO).into_os_string());
    for a in ["-map", "0:v:0", "-map", "1:a:0", "-c", "copy"] {
        args.push(a.into());
    }
    args.extend(
        super::super::download_audio::ffmpeg_language_tag(audio)
            .into_iter()
            .map(OsString::from),
    );
    args.push(scratch.as_os_str().to_os_string());
    args
}

/// How a split download goes on once yt-dlp has exited: ended, with
/// what the download ends in, or on to the ffmpeg fallback after a
/// join that failed.
#[derive(Debug)]
pub(super) enum Next {
    /// The download ends here.
    Done(Result<Transferred>),
    /// The join failed: the fallback downloads the stream whole, as it
    /// does after a yt-dlp run that failed.
    Fallback(AniError),
}

/// What a yt-dlp run that exited cleanly leads to. Without a `plan`,
/// the scratch is published ([`finish`]). Under one, the parts decide:
/// none written is a run that wrote nothing, which publishes nothing;
/// one without the other is the chosen audio not there — or its video
/// — and the download ends unavailable, never on another language; and
/// both are joined into the scratch under `deadline`, the parts
/// removed, and the scratch published.
pub(super) async fn exited<F>(
    plan: Option<&Plan>,
    scratch: &Scratch,
    target: &Path,
    deadline: tokio::time::Instant,
    on_line: &mut F,
) -> Next
where
    F: FnMut(&str) + Send,
{
    let Some(plan) = plan else {
        return Next::Done(finish(scratch, target, on_line).await);
    };
    match (
        is_whole(&scratch.path, VIDEO),
        is_whole(&scratch.path, AUDIO),
    ) {
        (true, true) => {}
        (false, false) => return Next::Done(finish(scratch, target, on_line).await),
        _ => {
            tracing::warn!(
                language = plan.audio.as_ref().map_or("", |a| a.language.as_str()),
                "download: yt-dlp fetched one part of two; the chosen audio is not in the master",
            );
            return Next::Done(Err(AniError::EpisodeUnavailable));
        }
    }
    let mut cmd = tokio::process::Command::new(&plan.ffmpeg);
    if let Some(p) = &plan.child_path {
        cmd.env("PATH", p);
    }
    cmd.args(join_args(&scratch.path, plan.audio.as_ref()));
    match run_tool(cmd, deadline, on_line, &mut false).await {
        Ok(ToolEnd::Exited) => {}
        Ok(ToolEnd::Outlived) => return Next::Done(Err(tool_lost())),
        Err(e) => {
            tracing::warn!(error = %e, "download: joining the parts failed");
            return Next::Fallback(e);
        }
    }
    // The parts are spent: removed before publication, so the folder
    // holds the episode's bytes once rather than twice for any longer
    // than the join took. What a removal leaves, the guard sweeps.
    for n in [VIDEO, AUDIO] {
        let _ = std::fs::remove_file(part(&scratch.path, n));
    }
    Next::Done(finish(scratch, target, on_line).await)
}

#[cfg(test)]
#[path = "download_split_test.rs"]
mod tests;

#[cfg(test)]
#[path = "download_split_prop_test.rs"]
mod prop_tests;

// Whole transfers through the split, with stub tools staged as shell
// scripts, which only a unix runner spawns.
#[cfg(all(test, unix))]
#[path = "download_split_flow_test.rs"]
mod flow_tests;
