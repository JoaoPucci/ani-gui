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

/// The report for `episode` when its play failed with `error`: missing,
/// when the file found at the name of the episode before is not known
/// to hold it, though the source's file for that episode, `unsure` as
/// its first and last episode, holds it, and nothing has it apart
/// ([`crate::commands::play_sources::nothing_has`]), naming that
/// episode: the viewer is not sent to a file that may not hold it, and
/// the range goes on.
/// Otherwise the failure, for [`range_report`] to weigh.
pub(super) fn missing_when_none_has(
    unsure: Option<(u32, u32)>,
    episode: &str,
    error: AniError,
) -> Result<String> {
    match unsure {
        Some((first, _))
            if crate::commands::play_sources::nothing_has(&error)
                && included(unsure, episode).is_some() =>
        {
            Ok(format!("{MISSING} {episode} {first}"))
        }
        _ => Err(error),
    }
}

/// What a range download does with `episode` when its play failed
/// with `error`: the report it goes on with, or the failure that ends
/// it. An episode nothing has, in the range's audio and copy
/// ([`crate::commands::play_sources::nothing_has`]), is reported
/// missing from the file before it when that may hold it, and
/// unavailable otherwise; the range goes on either way. Any other
/// failure ends the range, and a single episode's failure, `range`
/// false, is the download's.
pub(super) fn range_report(
    range: bool,
    unsure: Option<(u32, u32)>,
    episode: &str,
    error: AniError,
) -> Result<String> {
    if !range {
        return Err(error);
    }
    match missing_when_none_has(unsure, episode, error) {
        Err(error) if crate::commands::play_sources::nothing_has(&error) => {
            Ok(format!("{UNAVAILABLE} {episode}"))
        }
        reported => reported,
    }
}

/// The key of a range's report that an episode no source has in the
/// range's audio and copy was skipped, the range going on: the episode.
pub(crate) const UNAVAILABLE: &str = "status.download.unavailable";

/// The key of a range's report that an episode is had by no source
/// apart and may be in the file of the episode before, which is not
/// known to hold it: the episode, and that file's first episode.
pub(crate) const MISSING: &str = "status.download.missing";

/// The key of a range's report that an episode is held by an earlier
/// episode's file, which was downloaded.
pub(crate) const INCLUDED: &str = "status.download.included";

/// The episode `resolved` served, and the last its file holds, when
/// the source that served it keeps it as holding more. Nothing of a
/// file another copy than the numbered one served
/// ([`crate::commands::play_sources::numbered_file`]).
pub(super) fn holds(
    state: &AppState,
    kitsu: &str,
    ask: &crate::sources::EpisodeAsk,
    resolved: &crate::offer::play::Resolved,
) -> Option<(u32, u32)> {
    let first = ask
        .number()
        .filter(|_| crate::commands::play_sources::numbered_file(resolved))?;
    let scope = crate::sources::facts::ShowScope::new(resolved.played.source, kitsu, ask.audio);
    crate::sources::joins::covers(&state.cache_pool, &scope, first).map(|last| (first, last))
}
