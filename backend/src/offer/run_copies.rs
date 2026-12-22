//! What the walk makes of a file served: taken in the copy it was
//! served in ([`super::super::plan::taken`]), or not at all. Split from
//! [`super`] for the per-file complexity bar.

use super::super::plan::{taken, Which};
use super::Walk;
use crate::sources::notes;
use crate::sources::{CopyServed, EpisodeAsk, Served};

impl Walk<'_, '_> {
    /// What step `i` makes of `served`, its answer to `ask`. A file in a
    /// copy the play does not take is no answer, and nothing is noted
    /// of it: the source has the episode, in another copy. Nor is a
    /// file taken as a copy the plan does not ask of its source, one it
    /// noted it has nothing for or the wrong file of. A file taken as
    /// another copy than its step asked for is that copy's answer: its
    /// notes, its length check and the subtitles it carries are that
    /// copy's. A file in a copy no step asks for, which a play naming
    /// none takes, is noted nowhere.
    pub(super) fn answered(
        &mut self,
        i: usize,
        ask: &EpisodeAsk,
        served: Served,
    ) -> Option<Served> {
        let which = self.steps[i].which;
        let named = which == Which::AsAsked && ask.version.is_some();
        let copy = served.copy_served(self.asked.ask.version.as_deref());
        let took = taken(which, named, self.asked.copies, copy)?;
        if took != which {
            let source = self.steps[i].source;
            if !self.asks(source, took) {
                return None;
            }
            self.steps[i].which = took;
        }
        self.unnoted[i] = copy == CopyServed::Other;
        if let Some(spot) = self.spot(i) {
            // Served, the source has the episode: a "not there" it
            // noted goes, so a show found finished since does not hold
            // back what it just played. Another copy says nothing of
            // the numbered one's.
            if copy != CopyServed::Other {
                notes::note_there_spot(self.pool, &spot);
            }
            let languages = served
                .subtitle_languages()
                .into_iter()
                .map(str::to_owned)
                .collect();
            notes::note_subtitles(self.pool, &spot, languages, self.now);
        }
        Some(served)
    }

    /// Whether the plan asks `source` for the `which` copy.
    fn asks(&self, source: crate::sources::SourceId, which: Which) -> bool {
        self.steps
            .iter()
            .any(|step| step.source == source && step.which == which)
    }
}
