//! The listing's slower site, read for the answer: waited for when
//! nothing plays yet, or left running behind the answer under a
//! ticket the page waits on. Split from `answer_order.rs` to keep that
//! file under the CRAP gate's per-file bar.

use std::sync::Arc;

use super::reading::{settles, Reading};
use crate::commands::held_fill;
use crate::offer::merge::{Facts, SourceView, Standing};
use crate::offer::standing::{self, Seated};
use crate::sources::{Cx, SiteAccess};

impl Reading<'_> {
    /// What `seat` says once its site was asked and the answer waited
    /// for it. A read that left the source down (its failure put it
    /// down) is read as the next page read reads it: what it kept, as
    /// a source that cannot be asked, so what it remembers is offered.
    /// The answer carries no ticket, so the page would not read again
    /// to learn it.
    pub(super) async fn waited(&self, seat: &Seated) -> SourceView {
        let facts = self.said(seat, SiteAccess::Open).await;
        if standing::askable(self.state, seat.source.descriptor().id) {
            return SourceView {
                standing: seat.standing,
                facts,
                pending: false,
            };
        }
        SourceView {
            standing: Standing::Unusable,
            facts: self.said(seat, SiteAccess::Closed).await,
            pending: false,
        }
    }

    /// Start `seat`'s reading behind the answer, under a ticket the
    /// read being served carries, or join the one already running.
    /// `false` when no ticket could be had: the reading is then the
    /// caller's to wait for.
    pub(super) fn read_behind(&self, seat: &Seated) -> bool {
        let name = format!(
            "survey\u{0}{}\u{0}{}\u{0}{}",
            seat.source.descriptor().id.label(),
            self.show.query.kitsu_id,
            self.audio.mode()
        );
        let Some(held) = held_fill::work::hold(self.state, &name) else {
            return false;
        };
        tracing::debug!(
            ticket = held.ticket,
            kitsu_id = %self.show.query.kitsu_id,
            "offer: a reading is behind the answer"
        );
        if let Some(running) = held.started {
            let (state, source) = (Arc::clone(self.state), Arc::clone(&seat.source));
            let (query, ceiling, audio) = (self.show.query.clone(), self.show.ceiling, self.audio);
            let cx = Cx {
                class: self.class,
                site: SiteAccess::Open,
            };
            tokio::spawn(async move {
                let said = Facts::of(&source.survey(&cx, &query, audio, ceiling).await);
                // Landed when the source kept what it said, so the
                // page's next read is served it; and when the source
                // can no longer be asked, as when this reading's
                // failure took it down: the page's next read asks it
                // nothing and is served what it remembers.
                if settles(&said)
                    || matches!(said, Facts::Carried(_))
                    || !standing::askable(&state, source.descriptor().id)
                {
                    running.landed();
                }
            });
        }
        true
    }
}
