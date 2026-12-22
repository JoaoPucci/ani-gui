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
//! the site answered with no rows is kept as asked for
//! [`ASKED_AGAIN_SECS`], so the next check within it asks nothing. One
//! the site failed, the gate refused, or cut off at its time (which it
//! may have spent waiting its turn at the gate) is asked again by the
//! next check. Two checks asking for the same rows at once ask once:
//! the second reads nothing, and the next check reads what the first
//! kept. What the site answers counts in hianime's health as any
//! check's does; a refused ask, a cut-off one and a paced one out of
//! time count nothing. Nothing is asked or kept with the rollout
//! switch off.

use std::time::Duration;

use super::memory::{self, Episode, Row};
use super::Remembered;
use crate::cache::{meta_cache_get, meta_cache_put};
use crate::error::AniError;
use crate::scraper::gate::ScrapePriority;
use crate::scraper::provider::ProviderId;
use crate::sources::facts::now;
use crate::sources::health::{self, Outcome};
use crate::sources::{Audio, Cx, ShowQuery, SiteAccess, SourceId};

/// How long an ask of one episode's rows is given: a row the site does
/// not send in that time is not read.
pub(super) const ROWS_WITHIN: Duration = Duration::from_secs(10);

/// How long an ask that read no rows holds off the next.
pub(super) const ASKED_AGAIN_SECS: u64 = 3_600;

impl Remembered {
    /// The page each of hianime's rows for `show`'s episode `episode`
    /// in `audio` embeds, in hianime's order: from the rows kept, or,
    /// with none kept and `cx` leaving the site open, from one ask of
    /// the site. `None` when neither reads any, while hianime is
    /// switched off, with the rollout switch off, and while another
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
        // Another check asking for the same rows right now: its answer
        // is kept for the next, and this one asks nothing.
        let _asking = Asking::take(format!("{}\n{asked}", self.state.config_path.display()))?;
        let on = match crate::offer::mode::mode(&self.state.flags.current()) {
            crate::offer::Mode::Sources(on) => on,
            crate::offer::Mode::Legacy => return None,
        };
        match self.rows_of(cx, id, audio).await {
            Asked::Read(rows) => {
                let pages = in_audio(&rows, audio);
                memory::learn_episode(
                    pool,
                    on,
                    &show.kitsu_id,
                    (&copy.key, &label),
                    &Episode { slot, rows },
                );
                pages
            }
            Asked::NoneRead => {
                if let Err(error) = meta_cache_put(pool, &asked, "1", ASKED_AGAIN_SECS) {
                    tracing::warn!(?error, "hianime memory: an ask with no rows was not kept");
                }
                None
            }
            Asked::CutOff => None,
        }
    }

    /// The rows hianime's site lists for its episode `id`, asked once
    /// at `cx`'s priority within [`ROWS_WITHIN`].
    async fn rows_of(&self, cx: &Cx, id: u64, audio: Audio) -> Asked {
        let priority = if cx.class.paced() {
            ScrapePriority::Background
        } else {
            ScrapePriority::Interactive
        };
        let Ok(client) = crate::sources::registry::clients::client_for(
            &self.state,
            ProviderId::Hianime,
            priority,
        ) else {
            return Asked::CutOff;
        };
        // The mode question reads the episode's rows whatever it
        // answers. A read cut off at its time, which may have spent it
        // waiting its turn at hianime's gate, heard nothing of the site.
        let Ok(answered) =
            tokio::time::timeout(ROWS_WITHIN, client.has_mode(id, audio.mode())).await
        else {
            return Asked::CutOff;
        };
        // What the site's answer says of it counts in hianime's health
        // as any check's does. An ask the gate refused reached no site,
        // and a paced one out of time may never have left the app's own
        // pacing: neither says anything of the site, nor answers.
        let outcome = match &answered {
            Ok(_) => Outcome::Answered,
            Err(AniError::GateRefused) => return Asked::CutOff,
            Err(AniError::Timeout) if cx.class.paced() => return Asked::CutOff,
            Err(error) => health::failure_of(error).map_or(Outcome::Answered, Outcome::Failed),
        };
        health::record(&self.state.cache_pool, SourceId::Hianime, outcome, now());
        if matches!(outcome, Outcome::Failed(_)) {
            return Asked::CutOff;
        }
        client
            .take_heard_servers()
            .into_iter()
            .find(|(read, _)| *read == id)
            .map(|(_, rows)| rows.iter().map(Row::from).collect::<Vec<Row>>())
            .filter(|rows| !rows.is_empty())
            .map_or(Asked::NoneRead, Asked::Read)
    }
}

/// What one ask of an episode's rows came to.
enum Asked {
    /// The site listed these rows.
    Read(Vec<Row>),
    /// The site answered, about the rows or with an answer that says
    /// nothing of the site, and no row was read: held off for
    /// [`ASKED_AGAIN_SECS`].
    NoneRead,
    /// Nothing was heard of the rows: no client, the gate refused the
    /// ask, it ran out of its time (perhaps still waiting its turn), or
    /// the site failed it. Asked again by the next check.
    CutOff,
}

/// The asks of an episode's rows out now, by the app's config and
/// where an ask that read none is kept, so each app state's asks are
/// its own.
static ASKING: std::sync::Mutex<Vec<String>> = std::sync::Mutex::new(Vec::new());

/// One ask out, for as long as it is held.
struct Asking(String);

impl Asking {
    /// The ask at `key`, unless one is already out.
    fn take(key: String) -> Option<Self> {
        let mut out = ASKING
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if out.contains(&key) {
            return None;
        }
        out.push(key.clone());
        Some(Self(key))
    }
}

impl Drop for Asking {
    fn drop(&mut self) {
        ASKING
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .retain(|asking| *asking != self.0);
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

#[cfg(test)]
#[path = "memory_play_embeds_prop_test.rs"]
mod prop_tests;
