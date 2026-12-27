//! What hianime's rows offer a play that wants a subtitle language the
//! file it found lacks ([`crate::sources::Source::captioned`]).
//!
//! The rows are the episode's in the copy asked, as hianime listed them:
//! the ones the memory kept, or, with none kept and hianime's site open,
//! the ones one ask of the site reads, as a check's ask reads them
//! ([`super::embeds`]). Each page left to try ([`to_try`]) is played
//! through the site asked by number that serves it, as a remembered
//! episode is, in hianime's order and each in a window of its own, and
//! the first file with the language is served. One passed by for
//! lacking it is not kept to measure; one that answers gone is
//! forgotten. With the rollout switch off, or hianime switched off,
//! nothing is read or asked.

use tokio::time::Instant;

use super::memory::{self, memory_usable, Copy, Listing};
use super::{kind_of, Remembered};
use crate::scraper::provider::ResolvedStream;
use crate::sources::contract::ListedRow;
use crate::sources::{Captioned, Cx, EpisodeAsk, Passed, Served, ShowQuery, SiteAccess};

impl Remembered {
    /// `ask` of `show` from the first of hianime's rows for the episode
    /// whose file has the viewer's subtitle language, every row whose
    /// page `passed` names left out.
    pub(super) async fn captioned_rows(
        &self,
        cx: &Cx,
        show: &ShowQuery,
        ask: &EpisodeAsk,
        passed: &Passed,
    ) -> Captioned {
        let on = matches!(
            crate::offer::mode::mode(&self.state.flags.current()),
            crate::offer::Mode::Sources(_)
        );
        if !on || !memory_usable(self.off()) || show.kitsu_id.is_empty() {
            return Captioned::Unknown;
        }
        let kitsu_id = show.kitsu_id.as_str();
        let pool = &self.state.cache_pool;
        let Some(listing) = memory::listing(pool, kitsu_id) else {
            return Captioned::Unknown;
        };
        let Some((copy, label)) = listing
            .copy(ask.version.as_deref())
            .and_then(|copy| Some((copy, listing.listed_as(copy, &ask.episode)?)))
        else {
            return Captioned::Unknown;
        };
        let Some(slot) = super::embeds::slot_of(copy, &label) else {
            return Captioned::Unknown;
        };
        let asked = crate::history::guard::Asked::now(&self.state.history_path, Some(kitsu_id));
        let mut may_ask = cx.site == SiteAccess::Open;
        let reading = self.copy_pages(cx, (show, ask.audio), (copy, &label, slot), &mut may_ask);
        let Some(pages) = reading.await else {
            return Captioned::Unknown;
        };
        let readers = self.readers();
        let urls = to_try(&pages, passed, &|url| readers.read(url));
        let mode = ask.audio.mode();
        let kept = memory::current_episode(pool, kitsu_id, copy, &label);
        // Each address is the server its row was listed under.
        let server_of = |url: &str| {
            kept.as_ref()?
                .rows
                .iter()
                .find(|row| row.mode == mode && row.embed_url == url)
                .map(|row| row.name.clone())
        };
        let by = Instant::now() + ask.budget.total;
        let wanted = |stream: &ResolvedStream| ask.captions.found_in(&stream.subtitles);
        let (stream, gone) = self
            .tried(&urls, &ask.quality, (by, 0), &server_of, &wanted)
            .await;
        memory::forget_rows(pool, kitsu_id, &copy.key, &label, &gone);
        let Some(stream) = stream else {
            return Captioned::NoneHas;
        };
        self.stamp_numbering(copy, asked);
        Captioned::Served(served_as(show, &listing, copy, &label, stream))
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

#[cfg(test)]
#[path = "memory_play_captioned_prop_test.rs"]
mod prop_tests;
