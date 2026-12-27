//! The subtitle rule of a play (section 4.6): split from the walk so
//! each file stays inside the complexity ratchet's per-file bar.

use super::super::length_check::far;
use super::Walk;
use crate::sources::notes;
use crate::sources::{Addressing, Served};

#[path = "run_captions_listed.rs"]
mod listed;

impl Walk<'_, '_> {
    /// The file a play gets once `chosen`, step `i`'s, has been held to
    /// the viewer's subtitles: it plays unless it lacks the language
    /// the viewer wants and the next source asked by number has it, or
    /// else the source with a list of its own does ([`Self::listed`]),
    /// in a file that passes its own length check. Each is asked only
    /// then, and the next source's noted list answers first. A file a
    /// source with a list of its own served first is held to nothing.
    pub(super) async fn captions_checked(&mut self, i: usize, chosen: Served) -> (usize, Served) {
        let captions = &self.asked.ask.captions;
        if captions.found_in(&chosen.stream.subtitles) || !self.by_number(i) {
            return (i, chosen);
        }
        if let Some(next) = self.next_by_number(i).await {
            return next;
        }
        if let Some(listed) = self.listed(i).await {
            return listed;
        }
        (i, chosen)
    }

    /// The next source asked by number after step `i`, for the same
    /// copy, when its file has the language and passes its own length
    /// check.
    async fn next_by_number(&mut self, i: usize) -> Option<(usize, Served)> {
        let which = self.steps[i].which;
        let j = ((i + 1)..self.steps.len()).find(|j| self.steps[*j].which == which)?;
        if !self.by_number(j) || self.noted_lacking(j) {
            return None;
        }
        let next = self.served(j).await?;
        if !self.asked.ask.captions.found_in(&next.stream.subtitles) {
            return None;
        }
        let kitsu = self.kitsu_minutes(j);
        self.near(j, &next, kitsu, true).await.then_some((j, next))
    }

    /// Whether step `j`'s source noted its file's subtitles, without
    /// the language.
    fn noted_lacking(&self, j: usize) -> bool {
        let noted = self
            .spot(j)
            .map(|spot| notes::read(self.pool, &spot))
            .unwrap_or_default();
        noted
            .subtitles(self.now)
            .is_some_and(|languages| !self.asked.ask.captions.found_among(languages))
    }

    /// Whether `served`, step `j`'s file, passes its own length check
    /// against `kitsu`, Kitsu's length of its episode, measured as noted
    /// when `noted` (else measured afresh and not noted): one Kitsu has
    /// no length for passes. A file that passes holds its episode alone.
    async fn near(&mut self, j: usize, served: &Served, kitsu: Option<u32>, noted: bool) -> bool {
        let Some(kitsu) = kitsu else {
            return true;
        };
        let secs = if noted {
            self.length(j, served).await
        } else {
            self.measured(j, served).await
        };
        if secs.is_none_or(|secs| far(secs, kitsu)) {
            return false;
        }
        // Measured near Kitsu's length: it holds its episode alone.
        self.judged = Some((j, true));
        true
    }

    fn by_number(&self, i: usize) -> bool {
        self.seat(i).source.descriptor().addressing == Addressing::ByTrackerNumber
    }
}
