//! Whose pages a source's yes stands on, read from the pages its rows
//! embed for an episode ([`crate::offer::embeds`]): the registry is
//! where a page is told to be a source's own. Pure: it reads no clock
//! and asks nothing.

use super::{clients::direct_site, SourceId, ORDER};
use crate::scraper::direct::DirectSite;
use crate::sources::Audio;

/// What a check heard a source asked by number say it lacks, in the
/// audio the check asked about: a MyAnimeList entry's every episode,
/// or one episode of it. The checks read one episode's pages, and key
/// every lack to it ([`crate::offer::embeds`]).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Lacking {
    /// The source that said so.
    pub source: SourceId,
    /// The entry it was asked by.
    pub entry: u32,
    /// The entry's one episode it lacks; `None` when it lacks the show.
    pub episode: Option<u32>,
}

/// Whether every one of `pages`, the pages a source's rows embed for
/// an episode, is the page by number (`/stream/mal/<entry>/<episode>/<audio>`,
/// whatever its query) in `audio`, on its own host, of a source asked
/// by number heard to lack it (`lacking`). No page at all stands on
/// nothing, and says no such thing.
#[must_use]
pub fn stands_on_lack(pages: &[String], audio: Audio, lacking: &[Lacking]) -> bool {
    !pages.is_empty()
        && pages.iter().all(|page| {
            by_number(page, audio).is_some_and(|(source, entry, episode)| {
                lacking.iter().any(|lack| {
                    lack.source == source
                        && lack.entry == entry
                        && lack.episode.is_none_or(|lacked| lacked == episode)
                })
            })
        })
}

/// Whether `page` is the page by number in `audio`, on its own host,
/// of one of `sources` for its entry's episode `at` (entry, episode),
/// as the site asked by number asks it, naming no server of its own
/// (a `?s=backup` is another server): a copy a play has already had,
/// or knows offers nothing, and no new one to try.
#[must_use]
pub fn passed_over(page: &str, audio: Audio, at: (u32, u32), sources: &[SourceId]) -> bool {
    let plain = url::Url::parse(page).is_ok_and(|url| url.query().is_none());
    plain
        && by_number(page, audio).is_some_and(|(source, entry, episode)| {
            sources.contains(&source) && (entry, episode) == at
        })
}

/// The source, entry and episode `page` is by number in `audio`: a
/// page at `/stream/mal/<entry>/<episode>/<audio>` on the own host of a
/// source asked by number. `None` for any other page.
fn by_number(page: &str, audio: Audio) -> Option<(SourceId, u32, u32)> {
    let site = DirectSite::of_page(page)?;
    let source = ORDER
        .iter()
        .copied()
        .find(|id| direct_site(*id) == Some(site))?;
    let parsed = url::Url::parse(page).ok()?;
    let segments: Vec<&str> = parsed.path_segments()?.collect();
    match segments.as_slice() {
        ["stream", "mal", entry, episode, mode] if *mode == audio.mode() => {
            Some((source, entry.parse().ok()?, episode.parse().ok()?))
        }
        _ => None,
    }
}

#[cfg(test)]
#[path = "embeds_test.rs"]
mod tests;

#[cfg(test)]
#[path = "embeds_prop_test.rs"]
mod prop_tests;
