//! The pure rules hianime's memory plays by: where an extra's address
//! is guessed, what is asked of the memory first, which rows play, and
//! the copy a label names.

use super::memory;
use crate::commands::play_native_versions::VersionKind;
use crate::sources::registry::hianime::memory_listing::{numbered, renumbered};
use crate::sources::registry::memory::Readers;
use crate::sources::{EpisodeAsk, ShowQuery};

/// The addresses of row `slot` in `mode`, guessed from `episodes`'
/// rows: each remembered numbered address that names its own
/// episode's row, moved to `slot`, once each. A row is read here by
/// the row it was read for, not by the label it is kept under: that an
/// address named its own row says how the numbered address counts,
/// whichever episode the listing gives that row now.
pub(super) fn by_row(episodes: &[(String, memory::Episode)], mode: &str, slot: u32) -> Vec<String> {
    let mut urls: Vec<String> = Vec::new();
    for (_, episode) in episodes {
        for row in episode.rows.iter().filter(|row| row.mode == mode) {
            let names_its_row = numbered(&row.embed_url).is_some_and(|(_, n)| n == episode.slot);
            let moved = names_its_row
                .then(|| renumbered(&row.embed_url, episode.slot, slot))
                .flatten();
            if let Some(url) = moved.filter(|url| !urls.contains(url)) {
                urls.push(url);
            }
        }
    }
    urls
}

/// Whether `ask` of `show` is asked of the memory before hianime's
/// site: a copy other than the standard one, an episode with no whole
/// number (an extra), or one past the catalogue's count.
pub(super) fn asked_first(show: &ShowQuery, ask: &EpisodeAsk) -> bool {
    let named = ask
        .version
        .as_deref()
        .is_some_and(|label| label != VersionKind::Standard.as_str());
    let past = match ask.number() {
        None => true,
        Some(n) => show.episode_count.is_some_and(|count| n > count),
    };
    named || past
}

/// Whether `row` plays from memory in `mode`: it is in that audio, on
/// the host of a site that can be built here.
pub(super) fn plays(readers: &Readers, row: &memory::Row, mode: &str) -> bool {
    row.mode == mode && readers.read(&row.embed_url)
}

/// The copy a label names.
pub(super) fn kind_of(label: Option<&str>) -> Option<VersionKind> {
    [VersionKind::Standard, VersionKind::Uncensored]
        .into_iter()
        .find(|kind| Some(kind.as_str()) == label)
}
