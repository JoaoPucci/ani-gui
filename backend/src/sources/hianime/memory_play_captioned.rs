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
//! forgotten. Rows that all answered, none with the language, are kept
//! as such for a week, so the next play of the episode tries none of
//! them; an ask of the site that read no rows is the one ask too. The
//! whole of it keeps to the ask's budget, the rows' ask included. With
//! the rollout switch off, or hianime switched off, nothing is read or
//! asked.

use tokio::time::Instant;

use super::memory::{self, memory_usable, Copy, Listing};
use super::{kind_of, Remembered};
use crate::cache::{meta_cache_get, meta_cache_put};
use crate::scraper::provider::ResolvedStream;
use crate::sources::contract::ListedRow;
use crate::sources::{Captioned, Cx, EpisodeAsk, Passed, Served, ShowQuery, SiteAccess};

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

    /// The rows of `at`'s episode tried for the language: the rows kept,
    /// or one ask of the site for them as `cx` allows. A spent ask that
    /// read none leaves none with the language, as rows that held none
    /// do, which are kept as such for [`NONE_KEPT_SECS`].
    async fn rows_tried(&self, cx: &Cx, at: &At<'_>, passed: &Passed) -> Tried {
        let pool = &self.state.cache_pool;
        let (kitsu_id, copy, label) = (at.show.kitsu_id.as_str(), at.copy, at.label);
        let Some(slot) = super::embeds::slot_of(copy, label) else {
            return Tried::Unread;
        };
        let none_key = none_key(kitsu_id, (&copy.key, label), at.ask);
        if meta_cache_get(pool, &none_key).ok().flatten().is_some() {
            return Tried::NoneHas;
        }
        let asked = crate::history::guard::Asked::now(&self.state.history_path, Some(kitsu_id));
        let could_ask = cx.site == SiteAccess::Open;
        let mut may_ask = could_ask;
        let audio = at.ask.audio;
        let reading = self.copy_pages(cx, (at.show, audio), (copy, label, slot), &mut may_ask);
        let Ok(Some(pages)) = tokio::time::timeout_at(at.by, reading).await else {
            // An ask of the site, made or held off, is the one ask.
            return if could_ask && !may_ask {
                Tried::NoneHas
            } else {
                Tried::Unread
            };
        };
        let readers = self.readers();
        let urls = to_try(&pages, passed, &|url| readers.read(url));
        let kept = memory::current_episode(pool, kitsu_id, copy, label);
        let mode = audio.mode();
        // Each address is the server its row was listed under.
        let server_of = |url: &str| {
            kept.as_ref()?
                .rows
                .iter()
                .find(|row| row.mode == mode && row.embed_url == url)
                .map(|row| row.name.clone())
        };
        let turned = std::sync::atomic::AtomicUsize::new(0);
        let wanted = |stream: &ResolvedStream| {
            let has = at.ask.captions.found_in(&stream.subtitles);
            if !has {
                turned.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
            }
            has
        };
        let (stream, gone) = self
            .tried(&urls, &at.ask.quality, (at.by, 0), &server_of, &wanted)
            .await;
        memory::forget_rows(pool, kitsu_id, &copy.key, label, &gone);
        let Some(stream) = stream else {
            // Every row tried answered, and none had it.
            let answered = turned.into_inner() + gone.len();
            if !urls.is_empty() && answered == urls.len() {
                if let Err(error) = meta_cache_put(pool, &none_key, "1", NONE_KEPT_SECS) {
                    tracing::warn!(
                        ?error,
                        "hianime memory: rows without the language were not kept"
                    );
                }
            }
            return Tried::NoneHas;
        };
        self.stamp_numbering(copy, asked);
        Tried::Served(stream)
    }
}

/// How long rows that held no file with a language are kept as such:
/// a week, as a noted subtitle list is read.
pub(crate) const NONE_KEPT_SECS: u64 = 7 * 24 * 3_600;

/// The episode a captioned ask is for, and by when it ends.
struct At<'a> {
    show: &'a ShowQuery,
    ask: &'a EpisodeAsk,
    copy: &'a Copy,
    label: &'a str,
    by: Instant,
}

/// What trying the rows came to.
enum Tried {
    Served(ResolvedStream),
    NoneHas,
    /// No rows were read, and none could be asked for.
    Unread,
}

/// Where rows of copy `key`'s episode `label` of the Kitsu entry
/// `kitsu_id`, in `ask`'s audio, are kept as holding no file with the
/// language `ask` wants.
fn none_key(kitsu_id: &str, (key, label): (&str, &str), ask: &EpisodeAsk) -> String {
    format!(
        "{}{}:{kitsu_id}|{key}|{label}|{}|{}|{}",
        crate::cache::families::SOURCE_CAPTIONS_NONE,
        super::super::DESCRIPTOR.id.label(),
        ask.audio.mode(),
        ask.captions.remembered.as_deref().unwrap_or_default(),
        ask.captions.locale,
    )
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
