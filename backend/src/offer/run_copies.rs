//! What the walk makes of a file served: taken in the copy it was
//! served in ([`super::super::plan::taken`]), or not at all. Split from
//! [`super`] for the per-file complexity bar.

use super::super::plan::{taken, Which};
use super::Walk;
use crate::sources::notes;
use crate::sources::{EpisodeAsk, Served};

impl Walk<'_, '_> {
    /// What step `i` makes of `served`, its answer to `ask`. A file in a
    /// copy the play does not take is no answer, and nothing is noted
    /// of it: the source has the episode, in another copy. A file taken
    /// as another copy than its step asked for is that copy's answer
    /// from then on, and the subtitles it carries are noted where that
    /// copy's are.
    pub(super) fn answered(
        &mut self,
        i: usize,
        ask: &EpisodeAsk,
        served: Served,
    ) -> Option<Served> {
        let which = self.steps[i].which;
        let named = which == Which::AsAsked && ask.version.is_some();
        let copy = served.copy_served(ask.version.as_deref());
        let took = taken(which, named, self.asked.copies, copy)?;
        if took != which {
            self.fell_to(i, took);
        }
        if let Some(spot) = self.spot(i) {
            let languages = served
                .subtitle_languages()
                .into_iter()
                .map(str::to_owned)
                .collect();
            notes::note_subtitles(self.pool, &spot, languages, self.now);
        }
        Some(served)
    }

    /// Step `i`'s answer taken as the `which` copy: its source's own
    /// step for that copy, later in the plan, has its answer already and
    /// is not asked again.
    fn fell_to(&mut self, i: usize, which: Which) {
        let source = self.steps[i].source;
        self.steps[i].which = which;
        for j in (i + 1)..self.steps.len() {
            if self.steps[j].source == source && self.steps[j].which == which {
                self.answers[j] = Some(None);
            }
        }
    }
}
