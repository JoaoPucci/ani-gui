//! What hianime's rows offer a play that wants a subtitle language the
//! file it found lacks ([`crate::sources::Source::captioned`]).
//!
//! The rows are the episode's in the copy asked, as hianime listed
//! them: the ones the memory kept, or, with none kept and hianime's
//! site open, the ones one ask of the site reads, as a check's ask
//! reads them ([`super::embeds`]). Each page left to try ([`to_try`])
//! is played through the site asked by number that serves it, as a
//! remembered episode is, in hianime's order and each in a window of
//! its own, and the first file with the language is served. One passed
//! by for lacking it is not kept to measure; one that answers gone is
//! forgotten. Rows that were all tried, none passed over, and all
//! answered, some with a file without the language and the rest gone,
//! are kept as such for a week, while hianime lists the same rows, so
//! the next play of the episode tries none of them; an ask of the site
//! that read no rows is the one ask too. The whole of it keeps to the
//! ask's budget, the rows' ask included. With the rollout switch off,
//! or hianime switched off, nothing is read or asked.

use tokio::time::Instant;

use super::memory::{self, memory_usable, Copy, Listing};
use super::{kind_of, Remembered};
use crate::scraper::provider::ResolvedStream;
use crate::sources::contract::ListedRow;
use crate::sources::{Captioned, Cx, EpisodeAsk, Passed, Served, ShowQuery};

impl Remembered {
    /// `ask` of `show` from the first of hianime's rows for the episode
    /// whose file has the viewer's subtitle language, every row whose
    /// page `passed` names left out, all within `ask`'s budget counted
    /// from now.
    pub(super) async fn captioned_rows(
        &self,
        cx: &Cx,
        show: &ShowQuery,
        ask: &EpisodeAsk,
        passed: &Passed,
    ) -> Captioned {
        let by = Instant::now() + ask.budget.total;
        let on = matches!(
            crate::offer::mode::mode(&self.state.flags.current()),
            crate::offer::Mode::Sources(_)
        );
        if !on || !memory_usable(self.off()) || show.kitsu_id.is_empty() {
            return Captioned::Unknown;
        }
        let Some(listing) = memory::listing(&self.state.cache_pool, &show.kitsu_id) else {
            return Captioned::Unknown;
        };
        let Some((copy, label)) = listing
            .copy(ask.version.as_deref())
            .and_then(|copy| Some((copy, listing.listed_as(copy, &ask.episode)?)))
        else {
            return Captioned::Unknown;
        };
        let at = At {
            show,
            ask,
            copy,
            label: &label,
            by,
        };
        match self.rows_tried(cx, &at, passed).await {
            Tried::Served(stream) => {
                Captioned::Served(served_as(show, &listing, copy, &label, stream))
            }
            Tried::NoneHas => Captioned::NoneHas,
            Tried::Unread => Captioned::Unknown,
        }
    }
}

/// `stream`, served as episode `label` of `copy`, named as the released
/// play names it: under the copy's title, an episode past a count no
/// reading of the copy reached as unverified, and by the number an
/// earlier version gave it too.
pub(super) fn served_as(
    show: &ShowQuery,
    listing: &Listing,
    copy: &Copy,
    label: &str,
    stream: ResolvedStream,
) -> Served {
    // With no count from the catalogue now, the count the copy's
    // listing was read to stands.
    let unverified = copy.unread_past.is_some_and(|read_to| {
        label
            .parse::<u32>()
            .is_ok_and(|n| n > show.episode_count.unwrap_or(read_to))
    });
    Served {
        stream,
        length_secs: None,
        audio_languages: Vec::new(),
        listed: Some(ListedRow {
            title: copy.title.clone(),
            episode: label.to_string(),
            former: listing.former(&copy.key, label).map(str::to_string),
            unverified,
            copy: kind_of(copy.label.as_deref()),
        }),
    }
}

/// The pages of `pages` a play wanting a subtitle language tries, in
/// their order: each once, none `passed` names, and only those `read`
/// says a site here plays.
pub(super) fn to_try(
    pages: &[String],
    passed: &dyn Fn(&str) -> bool,
    read: &dyn Fn(&str) -> bool,
) -> Vec<String> {
    let mut tried: Vec<String> = Vec::new();
    for page in pages {
        if !passed(page) && read(page) && !tried.contains(page) {
            tried.push(page.clone());
        }
    }
    tried
}

#[path = "memory_play_captioned_rows.rs"]
mod rows;
use rows::{At, Tried};

#[cfg(test)]
#[path = "memory_play_captioned_prop_test.rs"]
mod prop_tests;
