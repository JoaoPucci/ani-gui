//! Whose pages a source's yes stands on, read from the pages its rows
//! name for an episode. Pure: it reads no clock and asks nothing.

use crate::scraper::direct::DirectSite;
use crate::sources::Audio;

/// What a check heard a site asked by number say it lacks, in the
/// audio the check asked about: a MyAnimeList entry's every episode,
/// or one episode of it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Lacking {
    /// The site that said so.
    pub site: DirectSite,
    /// The entry it was asked by.
    pub entry: u32,
    /// The entry's one episode it lacks; `None` when it lacks the show.
    pub episode: Option<u32>,
}

/// Whether every one of `pages`, the pages a source's rows name for an
/// episode, is a site's page by number (`/stream/mal/<entry>/<episode>/<audio>`,
/// whatever its query) in `audio` that the site was heard to lack
/// (`lacking`). No page at all stands on nothing, and says no such
/// thing.
#[must_use]
pub fn stands_on_lack(pages: &[String], audio: Audio, lacking: &[Lacking]) -> bool {
    !pages.is_empty()
        && pages.iter().all(|page| {
            by_number(page, audio).is_some_and(|(site, entry, episode)| {
                lacking.iter().any(|lack| {
                    lack.site == site
                        && lack.entry == entry
                        && lack.episode.is_none_or(|lacked| lacked == episode)
                })
            })
        })
}

/// The site, entry and episode `page` is by number in `audio`: a page
/// at `/stream/mal/<entry>/<episode>/<audio>` on a site's own host.
/// `None` for any other page.
fn by_number(page: &str, audio: Audio) -> Option<(DirectSite, u32, u32)> {
    let site = DirectSite::of_page(page)?;
    let parsed = url::Url::parse(page).ok()?;
    let segments: Vec<&str> = parsed.path_segments()?.collect();
    match segments.as_slice() {
        ["stream", "mal", entry, episode, mode] if *mode == audio.mode() => {
            Some((site, entry.parse().ok()?, episode.parse().ok()?))
        }
        _ => None,
    }
}

#[cfg(test)]
#[path = "embeds_rule_test.rs"]
mod tests;

#[cfg(test)]
#[path = "embeds_rule_prop_test.rs"]
mod prop_tests;
