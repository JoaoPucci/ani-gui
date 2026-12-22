//! The pages hianime's rows embed for one whole episode, as a check
//! reads them ([`crate::offer::embeds`]): from the rows the memory
//! kept, which hianime's own check samples as it walks a show's
//! listing, and otherwise asked of hianime's site for that episode
//! alone, by the id its listing kept.
//!
//! The episode is the numbered copy's, as its listing labels it now.
//! Rows kept for it are read while the copy lists it at the row they
//! were read for. With none kept, the site is asked only when the
//! check leaves it open and the listing kept the episode's id: one
//! request, through hianime's own gate at the check's priority, given
//! [`ROWS_WITHIN`]. Rows it reads are kept as any read's are. An ask
//! that reads none is kept as asked for [`ASKED_AGAIN_SECS`], so the
//! next check within it asks nothing.

use std::time::Duration;

use super::memory::{self, Episode, Row};
use super::Remembered;
use crate::cache::{meta_cache_get, meta_cache_put};
use crate::scraper::gate::ScrapePriority;
use crate::scraper::provider::ProviderId;
use crate::sources::{Audio, Cx, ShowQuery, SiteAccess};

/// How long an ask of one episode's rows is given: a row the site does
/// not send in that time is not read.
pub(super) const ROWS_WITHIN: Duration = Duration::from_secs(10);

/// How long an ask that read no rows holds off the next.
pub(super) const ASKED_AGAIN_SECS: u64 = 3_600;

impl Remembered {
    /// The page each of hianime's rows for `show`'s episode `episode`
    /// in `audio` embeds, in hianime's order: from the rows kept, or,
    /// with none kept and `cx` leaving the site open, from one ask of
    /// the site. `None` when neither reads any, and while hianime is
    /// switched off.
    pub(super) async fn embedded(
        &self,
        cx: &Cx,
        show: &ShowQuery,
        audio: Audio,
        episode: u32,
    ) -> Option<Vec<String>> {
        if self.off() || show.kitsu_id.is_empty() {
            return None;
        }
        let pool = &self.state.cache_pool;
        let listing = memory::listing(pool, &show.kitsu_id)?;
        let copy = listing.numbered()?;
        let label = episode.to_string();
        let slot = copy
            .listed
            .iter()
            .find(|(_, listed)| *listed == label)
            .map(|(slot, _)| *slot)?;
        if let Some(kept) = memory::current_episode(pool, &show.kitsu_id, copy, &label) {
            return in_audio(&kept.rows, audio);
        }
        if cx.site == SiteAccess::Closed {
            return None;
        }
        let id = copy
            .ids
            .iter()
            .find(|(listed, _)| *listed == slot)
            .map(|(_, id)| *id)?;
        let asked = asked_key(&show.kitsu_id, &copy.key, &label, audio);
        if meta_cache_get(pool, &asked).ok().flatten().is_some() {
            return None;
        }
        let Some(rows) = self.rows_of(cx, id, audio).await else {
            if let Err(error) = meta_cache_put(pool, &asked, "1", ASKED_AGAIN_SECS) {
                tracing::warn!(?error, "hianime memory: an ask with no rows was not kept");
            }
            return None;
        };
        let pages = in_audio(&rows, audio);
        if let crate::offer::Mode::Sources(on) =
            crate::offer::mode::mode(&self.state.flags.current())
        {
            memory::learn_episode(
                pool,
                on,
                &show.kitsu_id,
                (&copy.key, &label),
                &Episode { slot, rows },
            );
        }
        pages
    }

    /// The rows hianime's site lists for its episode `id`, asked once
    /// at `cx`'s priority within [`ROWS_WITHIN`]. `None` when the site
    /// read none.
    async fn rows_of(&self, cx: &Cx, id: u64, audio: Audio) -> Option<Vec<Row>> {
        let priority = if cx.class.paced() {
            ScrapePriority::Background
        } else {
            ScrapePriority::Interactive
        };
        let client = crate::sources::registry::clients::client_for(
            &self.state,
            ProviderId::Hianime,
            priority,
        )
        .ok()?;
        // The mode question reads the episode's rows whatever it
        // answers; a read cut off at its time reads none.
        if tokio::time::timeout(ROWS_WITHIN, client.has_mode(id, audio.mode()))
            .await
            .is_err()
        {
            return None;
        }
        client
            .take_heard_servers()
            .into_iter()
            .find(|(read, _)| *read == id)
            .map(|(_, rows)| rows.iter().map(Row::from).collect())
            .filter(|rows: &Vec<Row>| !rows.is_empty())
    }
}

/// The page each of `rows` in `audio` embeds, in their order. `None`
/// when none is in that audio.
fn in_audio(rows: &[Row], audio: Audio) -> Option<Vec<String>> {
    let pages: Vec<String> = rows
        .iter()
        .filter(|row| row.mode == audio.mode())
        .map(|row| row.embed_url.clone())
        .collect();
    (!pages.is_empty()).then_some(pages)
}

/// Where an ask of copy `key`'s episode `label` of the Kitsu entry
/// `kitsu_id` in `audio` that read no rows is kept.
fn asked_key(kitsu_id: &str, key: &str, label: &str, audio: Audio) -> String {
    format!(
        "{}{}:{kitsu_id}|{key}|{label}|{}",
        crate::cache::families::SOURCE_EMBEDS_ASKED,
        super::super::DESCRIPTOR.id.label(),
        audio.mode()
    )
}
