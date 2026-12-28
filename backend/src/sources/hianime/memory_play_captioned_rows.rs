//! The rows a captioned ask tries ([`super`]): read, kept or asked
//! for, tried in order for the language, and kept a week when every one
//! was tried and answered, some with a file without it and the rest
//! gone. Split from the ask so each file stays inside
//! the complexity ratchet's per-file bar.

use tokio::time::Instant;

use super::super::memory::{self, Copy};
use super::super::Remembered;
use super::to_try;
use crate::cache::{meta_cache_get, meta_cache_put};
use crate::scraper::provider::ResolvedStream;
use crate::sources::notes::SUBTITLES_SECS;
use crate::sources::{Cx, EpisodeAsk, Passed, ShowQuery, SiteAccess};

impl Remembered {
    /// The rows of `at`'s episode tried for the language: the rows kept,
    /// or one ask of the site for them as `cx` allows. A spent ask that
    /// read none leaves none with the language, as rows that held none
    /// do; rows that were all tried and all answered, some without the
    /// language and the rest gone, are kept as such for
    /// [`SUBTITLES_SECS`], for as long as hianime lists the same rows.
    pub(super) async fn rows_tried(&self, cx: &Cx, at: &At<'_>, passed: &Passed) -> Tried {
        let pool = &self.state.cache_pool;
        let (kitsu_id, copy, label) = (at.show.kitsu_id.as_str(), at.copy, at.label);
        let Some(slot) = super::super::embeds::slot_of(copy, label) else {
            return Tried::Unread;
        };
        let asked = crate::history::guard::Asked::now(&self.state.history_path, Some(kitsu_id));
        // The rows can be asked for only of an episode whose id the
        // listing names, which one an earlier version kept does not.
        let could_ask = cx.site == SiteAccess::Open && copy.ids.iter().any(|(at, _)| *at == slot);
        let mut may_ask = cx.site == SiteAccess::Open;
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
        // Kept for these rows: a read listing others since tries them.
        let none_key = none_key(kitsu_id, (&copy.key, label), at.ask, &pages);
        if meta_cache_get(pool, &none_key).ok().flatten().is_some() {
            return Tried::NoneHas;
        }
        let readers = self.readers();
        let urls = to_try(&pages, passed, &|url| readers.read(url));
        // Every row's page is tried: none passed over, none on a site
        // that cannot play it.
        let every = urls.len() == pages.iter().collect::<std::collections::HashSet<_>>().len();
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
            // Every row tried, and every one answered, some with a file
            // and none with the language: a row gone says nothing of it,
            // and is forgotten so fresh rows are asked for, and a row
            // left untried says nothing either.
            let turned = turned.into_inner();
            if every && turned > 0 && turned + gone.len() == urls.len() {
                // A removal of the show from the history since the ask
                // began took what is kept of it: nothing is written back.
                crate::history::guard::hold(&self.state.history_path, |held| {
                    if held.removed_since(asked, &copy.key) {
                        return;
                    }
                    if let Err(error) = meta_cache_put(pool, &none_key, "1", SUBTITLES_SECS) {
                        tracing::warn!(
                            ?error,
                            "hianime memory: rows without the language were not kept"
                        );
                    }
                });
            }
            return Tried::NoneHas;
        };
        self.stamp_numbering(copy, asked);
        Tried::Served(stream)
    }
}

/// The episode a captioned ask is for, and by when it ends.
pub(super) struct At<'a> {
    pub(super) show: &'a ShowQuery,
    pub(super) ask: &'a EpisodeAsk,
    pub(super) copy: &'a Copy,
    pub(super) label: &'a str,
    pub(super) by: Instant,
}

/// What trying the rows came to.
pub(super) enum Tried {
    Served(ResolvedStream),
    NoneHas,
    /// No rows were read, and none could be asked for.
    Unread,
}

/// Where the rows whose pages are `pages`, of copy `key`'s episode
/// `label` of the Kitsu entry `kitsu_id`, in `ask`'s audio, are kept as
/// holding no file with the language `ask` wants. The pages are named
/// by a digest of them in their order, so other rows are kept apart.
fn none_key(
    kitsu_id: &str,
    (key, label): (&str, &str),
    ask: &EpisodeAsk,
    pages: &[String],
) -> String {
    use sha2::{Digest, Sha256};
    let digest = Sha256::digest(pages.join("\n").as_bytes());
    let rows: String = digest[..8]
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect();
    format!(
        "{}{}:{kitsu_id}|{key}|{label}|{}|{}|{}|{rows}",
        crate::cache::families::SOURCE_CAPTIONS_NONE,
        super::super::super::DESCRIPTOR.id.label(),
        ask.audio.mode(),
        ask.captions.remembered.as_deref().unwrap_or_default(),
        ask.captions.locale,
    )
}

#[cfg(test)]
#[path = "memory_play_captioned_rows_prop_test.rs"]
mod prop_tests;
