//! What a range download holds across files that hold several
//! episodes ([`crate::sources::joins`]): which later episode a file
//! holds, and the report that it is included in it. Split from
//! [`super`] for the per-file complexity bar.

use crate::app::AppState;
use crate::error::{AniError, Result};

/// The report for `episode` of a range when the file downloaded last,
/// `held` as its first episode and the last it holds, holds it too:
/// the stable key `status.download.included`, the episode and the
/// episode whose file holds it.
pub(super) fn included(held: Option<(u32, u32)>, episode: &str) -> Option<String> {
    let (first, last) = held?;
    let n: u32 = episode.parse().ok()?;
    (first < n && n <= last).then(|| format!("{INCLUDED} {n} {first}"))
}

/// The report for `episode` when its play failed with `error`: included
/// in the file kept at the name of the episode before, `unsure` as the
/// file resolved for it and the last it holds, when that file holds it
/// and nothing has it apart ([`crate::commands::play_sources::nothing_has`]).
/// Otherwise the failure, which ends the range.
pub(super) fn included_when_none_has(
    unsure: Option<(u32, u32)>,
    episode: &str,
    error: AniError,
) -> Result<String> {
    if crate::commands::play_sources::nothing_has(&error) {
        if let Some(line) = included(unsure, episode) {
            return Ok(line);
        }
    }
    Err(error)
}

/// The key of a range's report that an episode is held by an earlier
/// episode's file, which was downloaded.
pub(crate) const INCLUDED: &str = "status.download.included";

/// The episode `resolved` served, and the last its file holds, when
/// the source that served it keeps it as holding more.
pub(super) fn holds(
    state: &AppState,
    kitsu: &str,
    ask: &crate::sources::EpisodeAsk,
    resolved: &crate::offer::play::Resolved,
) -> Option<(u32, u32)> {
    let first = ask.number()?;
    let scope = crate::sources::facts::ShowScope::new(resolved.played.source, kitsu, ask.audio);
    crate::sources::joins::covers(&state.cache_pool, &scope, first).map(|last| (first, last))
}
