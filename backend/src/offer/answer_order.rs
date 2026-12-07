//! Who is asked, and how: the sources in their order, a site asked
//! only where the rules of [`super`] allow it, and a slower reading
//! left running behind the answer.

use std::sync::Arc;

use super::reading::{far_enough, settles, Reading};
use crate::commands::held_fill;
use crate::offer::merge::{self, Facts, SourceView};
use crate::offer::standing::Seated;
use crate::sources::{Addressing, Cx, SiteAccess};

impl Reading<'_> {
    /// What every source says, asking a site where the module's rules
    /// allow it.
    pub(super) async fn asked(&self, seated: &[Seated]) -> Vec<SourceView> {
        let mut views: Vec<SourceView> = Vec::new();
        for seat in seated.iter().filter(|seat| self.addresses(seat)) {
            let view = match seat.source.descriptor().addressing {
                Addressing::ByTrackerNumber => self.by_number(seat, &views).await,
                Addressing::ByOwnListing => self.by_listing(seat, &views).await,
            };
            views.push(view);
        }
        views
    }

    async fn by_number(&self, seat: &Seated, before: &[SourceView]) -> SourceView {
        let again = !self.class.kept_answers();
        let live = self.may_ask(seat) && (again || !far_enough(before, self.show.ceiling));
        let facts = match (live, again) {
            (true, true) => self.checked_again(seat).await,
            (true, false) => self.said(seat, SiteAccess::Open).await,
            (false, _) => self.said(seat, SiteAccess::Closed).await,
        };
        SourceView {
            standing: seat.standing,
            facts,
            pending: false,
        }
    }

    /// What `seat` says to a viewer's ask to check again: its site,
    /// with what is kept passed by. A site that did not answer has
    /// taken nothing back, so what was kept of it then stands.
    async fn checked_again(&self, seat: &Seated) -> Facts {
        match self.said(seat, SiteAccess::Open).await {
            Facts::Unknown => self.said(seat, SiteAccess::Closed).await,
            said => said,
        }
    }

    async fn by_listing(&self, seat: &Seated, before: &[SourceView]) -> SourceView {
        let view = |facts, pending| SourceView {
            standing: seat.standing,
            facts,
            pending,
        };
        let may_ask = self.may_ask(seat);
        if may_ask && !self.class.kept_answers() {
            // A viewer asked to check again and waits on exactly
            // this: what is kept is passed by and the site is asked
            // before the answer goes out.
            return view(self.checked_again(seat).await, false);
        }
        let kept = self.said(seat, SiteAccess::Closed).await;
        if settles(&kept) || !may_ask {
            return view(kept, false);
        }
        if !merge::anything_playable(before) {
            // Nothing to show yet: the reading is waited for.
            return view(self.said(seat, SiteAccess::Open).await, false);
        }
        if self.read_behind(seat) {
            view(kept, true)
        } else {
            view(self.said(seat, SiteAccess::Open).await, false)
        }
    }

    /// Start `seat`'s reading behind the answer, under a ticket the
    /// read being served carries, or join the one already running.
    /// `false` when no ticket could be had: the reading is then the
    /// caller's to wait for.
    fn read_behind(&self, seat: &Seated) -> bool {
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
            let source = Arc::clone(&seat.source);
            let (query, ceiling, audio) = (self.show.query.clone(), self.show.ceiling, self.audio);
            let cx = Cx {
                class: self.class,
                site: SiteAccess::Open,
            };
            tokio::spawn(async move {
                let said = Facts::of(&source.survey(&cx, &query, audio, ceiling).await);
                // Landed when the source kept what it said, so the
                // page's next read is served it.
                if settles(&said) || matches!(said, Facts::Carried(_)) {
                    running.landed();
                }
            });
        }
        true
    }
}
