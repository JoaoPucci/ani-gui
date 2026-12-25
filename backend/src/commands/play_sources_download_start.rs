//! What a download in the video sources settles before any source is
//! asked: the chosen folder, the tools, and the episodes it names.
//! Split from [`super`] for the per-file complexity bar.

use std::path::PathBuf;

use crate::app::AppState;
use crate::commands::download::DownloadArgs;
use crate::error::{AniError, Result};

/// The chosen folder, made, and the tool-search PATH. Refused before any
/// source is asked, as the released download is, when the PATH holds no
/// download tool.
///
/// # Errors
/// No destination, a folder that cannot be made, or no tool.
pub(super) fn prepared(
    state: &AppState,
    args: &DownloadArgs,
    path_env: &str,
) -> Result<(PathBuf, String)> {
    let dest = crate::commands::download::resolve_dest(args)?;
    std::fs::create_dir_all(&dest).map_err(|_| AniError::Io)?;
    let path_env = crate::commands::download::tool_search_path(state, path_env);
    if !crate::commands::download::a_download_tool_exists(&path_env) {
        return Err(AniError::FfmpegMissing);
    }
    Ok((dest, path_env))
}

/// The episodes a download of `episode` asks for, one after another:
/// each of the `range` it names, or the one episode.
pub(super) fn episodes(range: Option<(u32, u32)>, episode: &str) -> Vec<String> {
    match range {
        Some((first, last)) => (first..=last).map(|n| n.to_string()).collect(),
        None => vec![episode.trim().to_string()],
    }
}
