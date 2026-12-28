//! The subtitle rule's last ask (section 4.6): the source with a list
//! of its own, when no source asked by number gave the language. Split
//! from the rule so each file stays inside the complexity ratchet's
//! per-file bar.

use super::super::GRACE;
use super::Walk;
use crate::sources::registry::embeds::passed_over;
use crate::sources::{Captioned, Numbered, Served, SourceId};

impl Walk<'_, '_> {
    /// The file of the source with a list of its own, for step `i`'s
    /// copy, when it has the language and passes its own length check.
    ///
    /// Asked earlier in the play, its answer stands, and it is not
    /// asked again. Otherwise it is asked once to choose among its rows
    /// by the language ([`crate::sources::Source::captioned`]), told to
    /// pass over the page by number of every source asked by number
    /// whose copy offers nothing new ([`Self::passed_sources`]). A file
    /// it serves so is another row's than the one an ordinary ask
    /// serves, so nothing of it is written where the source's notes of
    /// its own file are kept: it is judged as any dub is, and measured
    /// against Kitsu's length still, with neither noted. When it cannot
    /// say which rows it has, it is asked the ordinary way.
    pub(super) async fn listed(&mut self, i: usize) -> Option<(usize, Served)> {
        let which = self.steps[i].which;
        let k =
            (0..self.steps.len()).find(|k| self.steps[*k].which == which && !self.by_number(*k))?;
        // Kitsu's length as the file's copy has it: one served in a copy
        // the play did not number has none, and plays unchecked.
        let (served, kitsu, noted) = match self.answers[k].clone() {
            Some(answer) => (answer?, self.kitsu_minutes(k), true),
            None => match self.captioned(k).await {
                Captioned::Served(served) => {
                    let kitsu = self.kitsu_minutes(k);
                    // No note of the source describes it.
                    self.unnoted[k] = true;
                    (self.judged(k, served).await?, kitsu, false)
                }
                Captioned::NoneHas => return None,
                Captioned::Unknown => {
                    let served = self.served(k).await?;
                    (served, self.kitsu_minutes(k), true)
                }
            },
        };
        if !self.asked.ask.captions.found_in(&served.stream.subtitles) {
            return None;
        }
        self.near(k, &served, kitsu, noted)
            .await
            .then_some((k, served))
    }

    /// Step `k`'s source asked for the language, within its budget. One
    /// cut past it has nothing with the language.
    async fn captioned(&mut self, k: usize) -> Captioned {
        let seat = self.seat(k).clone();
        let ask = self.asking(k, &seat);
        let cx = crate::sources::Cx {
            site: self.sites[k],
            ..self.asked.cx
        };
        let audio = self.asked.ask.audio;
        let at = match self.asked.ask.number().map(|n| self.asked.show.numbered(n)) {
            Some(Numbered::At { entry, episode }) => Some((entry, episode)),
            _ => None,
        };
        let sources = self.passed_sources();
        let passed = move |page: &str| at.is_some_and(|at| passed_over(page, audio, at, &sources));
        let id = self.steps[k].source;
        self.watch.asking(id);
        let asking = seat.source.captioned(&cx, self.asked.show, &ask, &passed);
        self.watch
            .over(id, tokio::time::timeout(ask.budget.total + GRACE, asking))
            .await
            .unwrap_or(Captioned::NoneHas)
    }

    /// The sources asked by number whose copy of the episode offers
    /// nothing new: asked in this play, whatever they answered, noted
    /// lacking the language, or not asked for a note that the episode
    /// is not there or that their file of it is the wrong one.
    fn passed_sources(&self) -> Vec<SourceId> {
        let skipped =
            self.skipped.iter().copied().filter(|id| {
                id.descriptor().addressing == crate::sources::Addressing::ByTrackerNumber
            });
        (0..self.steps.len())
            .filter(|m| {
                self.by_number(*m) && (self.answers[*m].is_some() || self.noted_lacking(*m))
            })
            .map(|m| self.steps[m].source)
            .chain(skipped)
            .collect()
    }
}
