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
/// episode's row, on a host and in an audio `counts_by_row` says count
/// by row ([`memory::Listing::counts_by_row`]), moved to `slot`, once
/// each. A row is read here by
/// the row it was read for, not by the label it is kept under: that an
/// address named its own row says how the numbered address counts,
/// whichever episode the listing gives that row now.
pub(super) fn by_row(
    episodes: &[(String, memory::Episode)],
    mode: &str,
    slot: u32,
    counts_by_row: impl Fn(&memory::Row) -> bool,
) -> Vec<String> {
    let mut urls: Vec<String> = Vec::new();
    for (_, episode) in episodes {
        for row in episode
            .rows
            .iter()
            .filter(|row| row.mode == mode && counts_by_row(row))
        {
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

/// Whether row `slot` still has a guess to ask in an audio other than
/// `mode`: an address [`by_row`] guesses from `episodes`' rows in that
/// audio that `read` reads (counting by row as `counts_by_row` says),
/// in an audio `gone` does not say every guess already answered gone
/// in. What answered gone in one audio
/// says nothing of another's address.
pub(super) fn guessable_elsewhere(
    episodes: &[(String, memory::Episode)],
    mode: &str,
    slot: u32,
    gone: impl Fn(&str) -> bool,
    read: impl Fn(&str) -> bool,
    counts_by_row: impl Fn(&memory::Row) -> bool,
) -> bool {
    let mut modes: Vec<&str> = episodes
        .iter()
        .flat_map(|(_, episode)| &episode.rows)
        .map(|row| row.mode.as_str())
        .filter(|other| *other != mode && !gone(other))
        .collect();
    modes.sort_unstable();
    modes.dedup();
    modes.into_iter().any(|other| {
        by_row(episodes, other, slot, &counts_by_row)
            .iter()
            .any(|url| read(url))
    })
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
