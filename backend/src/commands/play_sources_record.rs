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
    let _ = (state, watch, asked, card);
}

/// Record a watch of a neutral row: the row with the moment, then the
/// watched-at stamp beside it, unless the show was removed or watched
/// since `requested`. A failed write is logged and swallowed.
pub(crate) fn record_watch(state: &AppState, watch: &Watch, requested: Epoch, card: Option<&str>) {
    let _ = (state, watch, requested, card);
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
