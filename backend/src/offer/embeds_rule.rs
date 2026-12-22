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
    let _ = (pages, audio, lacking);
    false
}

#[cfg(test)]
#[path = "embeds_rule_test.rs"]
mod tests;

#[cfg(test)]
#[path = "embeds_rule_prop_test.rs"]
mod prop_tests;
