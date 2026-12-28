//! The pages hianime's rows embed for one whole episode, as a check
//! reads them ([`crate::offer::embeds`]): from the rows the memory
//! kept, which hianime's own check samples as it walks a show's
//! listing, and otherwise asked of hianime's site for that episode
//! alone, by the id its listing kept.
//!
//! The episode is every copy's that lists it, as its listing labels it
//! now, since a play falls back from one copy to another: any copy
//! whose rows are not read leaves the pages unknown, and one whose rows
//! hold none in the audio names none. Rows kept for a copy's episode
//! are read while the copy lists it at the row they were read for. With
//! none kept, the site is asked only when the check leaves it open and
//! the listing kept the episode's id, and for one copy per check at
//! most: one request, through hianime's own gate at the check's
//! priority, given [`ask::ROWS_WITHIN`]. Rows it reads are kept as any
//! read's are. An ask the site answered with no rows is kept as asked
//! for [`ask::ASKED_AGAIN_SECS`], so the next check within it asks
//! nothing. One the site failed, the gate refused, or cut off at its
//! time (which it may have spent waiting its turn at the gate) is asked
//! again by the next check. Two checks asking for the same rows at once
//! ask once: the second reads nothing, and the next check reads what
//! the first kept. What the site answers counts in hianime's health as
//! any check's does; a refused ask, a cut-off one, and one no viewer
//! waits on (a card's) that the site failed, count nothing. Nothing is asked
//! or kept with the rollout switch off.

#[path = "memory_play_embeds_ask.rs"]
mod ask;

use super::memory::{self, Copy, Row};
use super::Remembered;
use crate::sources::{Audio, Cx, ShowQuery, SiteAccess};

impl Remembered {
    /// The page each of hianime's rows for `show`'s episode `episode`
    /// in `audio` embeds, copy by copy in the listing's order: from the
    /// rows kept, or, with none kept for a copy and `cx` leaving the
    /// site open, from one ask of the site. A copy whose rows hold none
    /// in that audio has nothing a play could fall back to there, and
    /// names nothing. `None` when any copy that lists the episode has
    /// no rows read, when no row in that audio is named, while hianime
    /// is switched off, with the rollout switch off, and while another
    /// check's ask for the same rows is out.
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
        let listing = memory::listing(&self.state.cache_pool, &show.kitsu_id)?;
        let label = episode.to_string();
        let mut may_ask = cx.site == SiteAccess::Open;
        let mut pages = Vec::new();
        for copy in &listing.copies {
            let Some(slot) = slot_of(copy, &label) else {
                continue;
            };
            let read = self.copy_pages(cx, (show, audio), (copy, &label, slot), &mut may_ask);
            pages.extend(read.await?);
        }
        (!pages.is_empty()).then_some(pages)
    }

    /// The pages `copy`'s rows embed for its episode `label` at listing
    /// row `slot`, none when its rows hold none in the audio: from the
    /// rows kept, or asked of the site while `may_ask`, which one ask
    /// spends. `None` when no row is read.
    pub(super) async fn copy_pages(
        &self,
        cx: &Cx,
        (show, audio): (&ShowQuery, Audio),
        (copy, label, slot): (&Copy, &str, u32),
        may_ask: &mut bool,
    ) -> Option<Vec<String>> {
        let pool = &self.state.cache_pool;
        if let Some(kept) = memory::current_episode(pool, &show.kitsu_id, copy, label) {
            return Some(in_audio(&kept.rows, audio).unwrap_or_default());
        }
        if !std::mem::take(may_ask) {
            return None;
        }
        let id = copy
            .ids
            .iter()
            .find(|(listed, _)| *listed == slot)
            .map(|(_, id)| *id)?;
        let ask = ask::Ask {
            show,
            copy,
            label,
            slot,
            id,
            audio,
        };
        self.asked_for(cx, &ask).await
    }
}

/// The listing row at which `copy` lists the episode `label`.
pub(super) fn slot_of(copy: &Copy, label: &str) -> Option<u32> {
    copy.listed
        .iter()
        .find(|(_, listed)| listed == label)
        .map(|(slot, _)| *slot)
}

/// The page each of `rows` in `audio` embeds, in their order. `None`
/// when none is in that audio.
pub(super) fn in_audio(rows: &[Row], audio: Audio) -> Option<Vec<String>> {
    let pages: Vec<String> = rows
        .iter()
        .filter(|row| row.mode == audio.mode())
        .map(|row| row.embed_url.clone())
        .collect();
    (!pages.is_empty()).then_some(pages)
}

#[cfg(test)]
#[path = "memory_play_embeds_prop_test.rs"]
mod prop_tests;
