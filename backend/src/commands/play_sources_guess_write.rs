//! The row a guessed card's play leaves on the card's row as it
//! resolves ([`Guess`]) — split from `play_sources_guess.rs` for the
//! per-file complexity bar.

use super::Guess;
use crate::app::AppState;
use crate::commands::play_native_record::Watch;
use crate::history::guard::Asked;
use crate::history::HistoryEntry;

impl Guess<'_> {
    /// Write the row the play's resolve leaves on the card's row: the
    /// episode, no watch moment, and the streamed show's id only once
    /// the guess `settled`, when the cache alone accepts it
    /// ([`crate::commands::play_native_record::resolved_id`]). A row
    /// removed or watched since the play began gets nothing.
    pub(crate) fn write_resolved(
        &self,
        state: &AppState,
        watch: &Watch,
        asked: Asked<'_>,
        settled: bool,
    ) {
        if watch.show_id.is_empty() {
            return;
        }
        let kitsu_id = settled
            .then(|| {
                crate::commands::play_native_record::resolved_id(
                    state,
                    &watch.title,
                    Some(self.kitsu),
                )
            })
            .flatten();
        let entry = HistoryEntry {
            ep_no: watch.ep_no.clone(),
            id: watch.show_id.clone(),
            title: watch.title.clone(),
            watched_at: None,
            kitsu_id,
            own_number: true,
        };
        let wrote = crate::history::guard::hold(&state.history_path, |held| {
            if held.overtaken_since(asked, &watch.show_id) {
                return Ok(());
            }
            held.upsert_resolved(entry)?;
            held.played_from(&watch.show_id, asked.page);
            crate::commands::guessed_from::record(state, Some(self.row), &watch.show_id);
            Ok::<_, crate::error::AniError>(())
        });
        if let Err(e) = wrote {
            tracing::warn!(show_id = %watch.show_id, error = ?e, "history write failed after a guessed play in the video sources");
        }
    }
}
