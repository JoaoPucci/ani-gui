//! Who is asked, and how: the sources in their order, a site asked
//! only where the rules of [`super`] allow it, and a slower reading
//! waited for or left running behind the answer (`answer_behind.rs`).

use super::reading::{far_enough, settles, Reading};
use crate::offer::merge::{self, Facts, SourceView, Standing};
use crate::offer::standing::Seated;
use crate::sources::{Addressing, SiteAccess};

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
}
