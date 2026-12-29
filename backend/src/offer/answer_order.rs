//! Who is asked, and how: the sources in their order, a site asked
//! only where the rules of [`super`] allow it, and a slower reading
//! left running behind the answer.

use std::sync::Arc;

use super::reading::{far_enough, settles, Reading};
use crate::commands::held_fill;
use crate::offer::merge::{self, Facts, SourceView, Standing};
use crate::offer::standing::{self, Seated};
use crate::sources::{Addressing, Cx, SiteAccess};

impl Reading<'_> {
    /// What every source says, asking a site where the module's rules
    /// allow it.
    pub(super) async fn asked(&self, seated: &[Seated]) -> Vec<SourceView> {
        let mut views: Vec<SourceView> = Vec::new();
        let addressed: Vec<&Seated> = seated.iter().filter(|seat| self.addresses(seat)).collect();
        for seat in &addressed {
            let view = match seat.source.descriptor().addressing {
                Addressing::ByTrackerNumber => self.by_number(seat, &views).await,
                Addressing::ByOwnListing => self.by_listing(seat, &views).await,
            };
            views.push(view);
        }
        self.heed_embeds(&addressed, &mut views, true).await;
        views
    }

    async fn by_number(&self, seat: &Seated, before: &[SourceView]) -> SourceView {
        let again = !self.class.kept_answers();
        let live = self.may_ask(seat) && (again || !far_enough(before, self.show.ceiling));
        if live && again {
            return self.rechecked(seat).await;
        }
        if again {
            return self.unasked_again(seat).await;
        }
        let site = if live {
            SiteAccess::Open
        } else {
            SiteAccess::Closed
        };
        SourceView {
            standing: seat.standing,
            facts: self.said(seat, site).await,
            pending: false,
        }
    }

    /// What `seat` says on a viewer's ask to check again, its site
    /// asked before the answer goes out. A site whose answer settles
    /// nothing (it failed the ask, or said nothing either way) leaves
    /// the source silent: it is read for what it kept, as far as it
    /// was last seen while that is kept, which exists and cannot be played
    /// now, and nothing it kept is offered or taken for a verdict.
    async fn rechecked(&self, seat: &Seated) -> SourceView {
        let facts = self.said(seat, SiteAccess::Open).await;
        if facts != Facts::Unknown {
            return SourceView {
                standing: seat.standing,
                facts,
                pending: false,
            };
        }
        SourceView {
            standing: Standing::Silent,
            facts: self.said(seat, SiteAccess::Closed).await,
            pending: false,
        }
    }

    /// What `seat`, which cannot be asked, says on a viewer's ask to
    /// check again. It is read as far as it was last seen while that
    /// is kept, so it may hold more: what it holds is read as a
    /// silent source's, never as how far it goes. A "no" it kept,
    /// and kept facts that hold nothing, still stand.
    async fn unasked_again(&self, seat: &Seated) -> SourceView {
        let facts = self.said(seat, SiteAccess::Closed).await;
        let standing = if facts.held().is_some() {
            Standing::Silent
        } else {
            seat.standing
        };
        SourceView {
            standing,
            facts,
            pending: false,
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
            return self.rechecked(seat).await;
        }
        if !self.class.kept_answers() {
            return self.unasked_again(seat).await;
        }
        let kept = self.said(seat, SiteAccess::Closed).await;
        if settles(&kept) || !may_ask {
            return view(kept, false);
        }
        if !merge::anything_playable(before) {
            // Nothing to show yet: the reading is waited for.
            return self.waited(seat).await;
        }
        if self.read_behind(seat) {
            view(kept, true)
        } else {
            self.waited(seat).await
        }
    }

    /// What `seat` says once its site was asked and the answer waited
    /// for it. A read that left the source down (its failure put it
    /// down) is read as the next page read reads it: what it kept, as
    /// a source that cannot be asked, so what it remembers is offered.
    /// The answer carries no ticket, so the page would not read again
    /// to learn it.
    async fn waited(&self, seat: &Seated) -> SourceView {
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
