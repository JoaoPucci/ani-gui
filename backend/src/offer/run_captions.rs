//! The subtitle rule of a play (section 4.6): split from the walk so
//! each file stays inside the complexity ratchet's per-file bar.

use super::super::length_check::far;
use super::Walk;
use crate::sources::notes;
use crate::sources::{Addressing, Served};

impl Walk<'_, '_> {
    /// The file a play gets once `chosen`, step `i`'s, has been held to
    /// the viewer's subtitles: it plays unless it lacks the language
    /// the viewer wants and the next source asked by number has it, in
    /// a file that passes its own length check. That source is asked
    /// only then, and its noted list answers first. A source with a
    /// list of its own is never asked for its subtitles.
    pub(super) async fn captions_checked(&mut self, i: usize, chosen: Served) -> (usize, Served) {
        let captions = &self.asked.ask.captions;
        if captions.found_in(&chosen.stream.subtitles) || !self.by_number(i) {
            return (i, chosen);
        }
        let which = self.steps[i].which;
        let Some(j) = ((i + 1)..self.steps.len()).find(|j| self.steps[*j].which == which) else {
            return (i, chosen);
        };
        if !self.by_number(j) {
            return (i, chosen);
        }
        let noted = self
            .spot(j)
            .map(|spot| notes::read(self.pool, &spot))
            .unwrap_or_default();
        if noted
            .subtitles(self.now)
            .is_some_and(|languages| !captions.found_among(languages))
        {
            return (i, chosen);
        }
        let Some(next) = self.served(j).await else {
            return (i, chosen);
        };
        if !self.asked.ask.captions.found_in(&next.stream.subtitles) {
            return (i, chosen);
        }
        if let Some(kitsu) = self.kitsu_minutes(j) {
            let passes = self
                .length(j, &next)
                .await
                .is_some_and(|secs| !far(secs, kitsu));
            if !passes {
                return (i, chosen);
            }
            // Measured near Kitsu's length: it holds its episode alone.
            self.judged = Some((j, true));
        }
        (j, next)
    }

    fn by_number(&self, i: usize) -> bool {
        self.seat(i).source.descriptor().addressing == Addressing::ByTrackerNumber
    }
}
