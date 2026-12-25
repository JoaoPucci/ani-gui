//! What a play in the video sources writes to the history: one row,
//! keyed by the Kitsu entry ([`crate::history::neutral`]), titled by
//! the catalogue, its episode in the app's own numbering.
//!
//! The row's Kitsu id is its key, so there is no match to guard and
//! no mapping to write: the cour guard and the reverse mapping a
//! provider's row needs ([`super::play_native_record`]) do not apply.
//! Every other rule of a recording does — a show removed from
//! history since the play began gets no row from it, a watch recorded
//! since keeps its row, and the note of which Continue card the play
//! came from is settled with the row.

use crate::app::AppState;
use crate::history::guard::{Asked, Epoch};
use crate::history::HistoryEntry;

use super::play_native_record::Watch;

/// Write the row a play's resolve leaves: the episode it played, no
/// watch moment (a resolve is not a watch), the row's Kitsu id. A
/// failed write is logged and swallowed: the stream is resolved and
/// the viewer is waiting on it.
pub(crate) fn write_resolved(
    state: &AppState,
    watch: &Watch,
    asked: Asked<'_>,
    card: Option<&str>,
) {
    let Some(kitsu) = crate::history::neutral::kitsu_of(&watch.show_id) else {
        return;
    };
    let entry = row(watch, kitsu, None);
    let wrote = crate::history::guard::hold(&state.history_path, |held| {
        if held.overtaken_since(asked, &watch.show_id) {
            return Ok(());
        }
        held.upsert_resolved(entry)?;
        held.played_from(&watch.show_id, Some(kitsu));
        crate::commands::guessed_from::record(state, card, &watch.show_id);
        Ok::<_, crate::error::AniError>(())
    });
    if let Err(e) = wrote {
        tracing::warn!(show_id = %watch.show_id, error = ?e, "history write failed after a play in the video sources");
    }
}

/// Record a watch of a neutral row: the row with the moment, then the
/// watched-at stamp beside it, unless the show was removed or watched
/// since `requested` — or, for a watch tried again, its row watched
/// after `first_asked`, the moment its first try was asked in the
/// history's milliseconds ([`crate::history::guard::watched_after`]) —
/// which is no failure. A failed write is logged and answered.
///
/// # Errors
/// The history's read or write failing.
pub(crate) fn record_watch(
    state: &AppState,
    watch: &Watch,
    requested: Epoch,
    first_asked: Option<i64>,
    card: Option<&str>,
) -> crate::error::Result<()> {
    let Some(kitsu) = crate::history::neutral::kitsu_of(&watch.show_id) else {
        return Ok(());
    };
    let now = crate::history::now_ms();
    let entry = row(watch, kitsu, Some(now));
    let asked = Asked {
        begun: requested,
        page: Some(kitsu),
    };
    let recorded = crate::history::guard::hold(&state.history_path, |held| {
        if held.overtaken_since(asked, &watch.show_id)
            || overtaken_on_file(held, &watch.show_id, first_asked)?
        {
            return Ok(());
        }
        held.upsert(entry)?;
        held.played_from(&watch.show_id, Some(kitsu));
        if let Err(e) = crate::commands::kitsu::watched_at_put(state, &watch.show_id, now) {
            tracing::warn!(show_id = %watch.show_id, error = ?e, "watched-at stamp write failed");
        }
        crate::commands::guessed_from::record(state, card, &watch.show_id);
        Ok::<_, crate::error::AniError>(())
    });
    if let Err(e) = &recorded {
        tracing::warn!(show_id = %watch.show_id, error = ?e, "history write failed; the watch is not stamped");
    }
    recorded
}

/// Whether the row `id` was watched after `first_asked`, when a watch
/// tried again names the moment its first try was asked.
///
/// # Errors
/// The history cannot be read.
pub(crate) fn overtaken_on_file(
    held: &crate::history::guard::Held<'_>,
    id: &str,
    first_asked: Option<i64>,
) -> crate::error::Result<bool> {
    first_asked.map_or(Ok(false), |at| held.watched_after(id, at))
}

fn row(watch: &Watch, kitsu: &str, watched_at: Option<i64>) -> HistoryEntry {
    HistoryEntry {
        ep_no: watch.ep_no.clone(),
        id: watch.show_id.clone(),
        title: watch.title.clone(),
        watched_at,
        kitsu_id: Some(kitsu.to_string()),
        own_number: true,
    }
}

#[cfg(test)]
#[path = "play_sources_record_test.rs"]
mod tests;
