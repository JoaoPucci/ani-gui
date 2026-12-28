//! hianime's one ask of an episode's rows ([`super`]): held off after
//! an answer with no rows, one at a time per app state, never with the
//! rollout switch off, its outcome told to hianime's health, and the
//! rows it reads kept.

use std::time::Duration;

use super::super::memory::{self, Copy, Episode, Row};
use super::super::Remembered;
use super::in_audio;
use crate::cache::{meta_cache_get, meta_cache_put};
use crate::error::AniError;
use crate::scraper::gate::ScrapePriority;
use crate::scraper::provider::ProviderId;
use crate::sources::facts::now;
use crate::sources::health::{self, Outcome};
use crate::sources::{Audio, Cx, ShowQuery, SourceId};

/// How long an ask of one episode's rows is given: a row the site does
/// not send in that time is not read.
pub(crate) const ROWS_WITHIN: Duration = Duration::from_secs(10);

/// How long an ask that read no rows holds off the next.
pub(crate) const ASKED_AGAIN_SECS: u64 = 3_600;

/// The episode an ask is for.
pub(super) struct Ask<'a> {
    /// The show.
    pub show: &'a ShowQuery,
    /// Its numbered copy, as hianime's memory kept it.
    pub copy: &'a Copy,
    /// The episode, as the copy labels it.
    pub label: &'a str,
    /// The row of the copy's listing it is.
    pub slot: u32,
    /// hianime's id of it.
    pub id: u64,
    /// The audio asked about.
    pub audio: Audio,
}

impl Remembered {
    /// The pages the rows of `ask`'s episode embed in its audio, asked
    /// of hianime's site as `cx` says, none when the rows read hold
    /// none in it: `None` when an ask that read none is kept, another
    /// check's ask is out, the rollout switch is off, or the ask reads
    /// no row.
    pub(super) async fn asked_for(&self, cx: &Cx, ask: &Ask<'_>) -> Option<Vec<String>> {
        let pool = &self.state.cache_pool;
        let asked = asked_key(&ask.show.kitsu_id, &ask.copy.key, ask.label, ask.audio);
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
        match self.rows_of(cx, ask.id, ask.audio).await {
            Asked::Read(rows) => {
                // Rows read and none in the audio: known, and nothing to
                // name.
                let pages = Some(in_audio(&rows, ask.audio).unwrap_or_default());
                memory::learn_episode(
                    pool,
                    on,
                    &ask.show.kitsu_id,
                    (&ask.copy.key, ask.label),
                    &Episode {
                        slot: ask.slot,
                        rows,
                    },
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
            // A failure of the site's met by a card's check rests nothing,
            // and is no answer either.
            Err(error)
                if health::failure_of(error).is_some() && !health::failure_counts(cx.class) =>
            {
                return Asked::CutOff
            }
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

/// Where an ask of copy `key`'s episode `label` of the Kitsu entry
/// `kitsu_id` in `audio` that read no rows is kept.
fn asked_key(kitsu_id: &str, key: &str, label: &str, audio: Audio) -> String {
    format!(
        "{}{}:{kitsu_id}|{key}|{label}|{}",
        crate::cache::families::SOURCE_EMBEDS_ASKED,
        SourceId::Hianime.label(),
        audio.mode()
    )
}
