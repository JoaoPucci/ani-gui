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
    /// whose copy offers nothing new ([`Self::passed_sources`]); a file
    /// it serves so is judged as any dub is, and measured without being
    /// noted as its file of the episode, which an ordinary ask may not
    /// serve. When it cannot say which rows it has, it is asked the
    /// ordinary way.
    pub(super) async fn listed(&mut self, i: usize) -> Option<(usize, Served)> {
        let which = self.steps[i].which;
        let k =
            (0..self.steps.len()).find(|k| self.steps[*k].which == which && !self.by_number(*k))?;
        let (served, noted) = match self.answers[k].clone() {
            Some(answer) => (answer?, true),
            None => match self.captioned(k).await {
                Captioned::Served(served) => (self.judged(k, served).await?, false),
                Captioned::NoneHas => return None,
                Captioned::Unknown => (self.served(k).await?, true),
            },
        };
        if !self.asked.ask.captions.found_in(&served.stream.subtitles) {
            return None;
        }
        self.near(k, &served, noted).await.then_some((k, served))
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
    /// nothing new: asked in this play, whatever they answered, or
    /// noted lacking the language.
    fn passed_sources(&self) -> Vec<SourceId> {
        (0..self.steps.len())
            .filter(|m| {
                self.by_number(*m) && (self.answers[*m].is_some() || self.noted_lacking(*m))
            })
            .map(|m| self.steps[m].source)
            .collect()
    }
}
