//! What a split download's parts have left on disk: whether both are
//! whole, and what a run resumes from — split from `download_split` for
//! the per-file complexity bar.

use super::{part, Plan, AUDIO, VIDEO};
use std::path::Path;

/// The names in `scratch`'s folder that belong to its parts: those that
/// begin with the scratch's name and a dot.
pub(super) fn part_entries(scratch: &Path) -> Vec<(String, std::fs::Metadata)> {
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
/// the one-file path's otherwise ([`super::super::resumed_partials`]).
#[must_use]
pub(in super::super) fn resumed_for(
    plan: Option<&Plan>,
    scratch: &Path,
) -> crate::commands::download_progress::Resumed {
    match plan {
        Some(_) => resumed(scratch),
        None => super::super::resumed_partials(scratch),
    }
}

/// Whether part `n` beside `scratch` is a whole file with bytes in it.
pub(super) fn is_whole(scratch: &Path, n: u32) -> bool {
    std::fs::symlink_metadata(part(scratch, n)).is_ok_and(|m| m.is_file() && m.len() > 0)
}

/// Whether both parts beside `scratch` are whole and nothing of either
/// is still in flight — no partial, fragment, resume state or repair of
/// yt-dlp's beside them: a run taken down then has nothing left to
/// fetch, and the download goes straight to the join.
#[must_use]
pub(in super::super) fn fetched(plan: Option<&Plan>, scratch: &Path) -> bool {
    plan.is_some()
        && is_whole(scratch, VIDEO)
        && is_whole(scratch, AUDIO)
        && part_entries(scratch).len() == 2
}
