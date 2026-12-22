//! One reading of the sources for one show in one audio: what each
//! says, with its site open to the request or closed to it.

use std::sync::Arc;

use crate::app::AppState;
use crate::foundation::Show;
use crate::offer::merge::{self, Facts, SourceView, Standing};
use crate::offer::standing::Seated;
use crate::sources::{Addressing, Audio, Ceiling, Cx, RequestClass, SiteAccess};

/// Whether the sources read so far reach as far as the show is said
/// to go, so that the next source asked by number need not be: up to
/// the catalogue's count or hint, or, with neither, at all.
pub(super) fn far_enough(views: &[SourceView], ceiling: Ceiling) -> bool {
    let reach = merge::reach_together(views);
    match ceiling {
        Ceiling::Count(n) | Ceiling::Hint(n) => reach.is_some_and(|reach| reach >= n),
        Ceiling::Unknown => reach.is_some_and(|reach| reach > 0),
    }
}

/// Whether what a source has kept settles what it holds: a count, or
/// that it does not have the show. A show held with its extent
/// unread, a refusal by name and silence are each asked again.
pub(super) const fn settles(facts: &Facts) -> bool {
    match facts {
        Facts::Carried(held) => held.reach.is_some(),
        Facts::NotCarried => true,
        Facts::NothingNamed | Facts::Unknown => false,
    }
}

/// One reading of the sources for one show in one audio.
pub(super) struct Reading<'a> {
    pub(super) state: &'a Arc<AppState>,
    pub(super) show: &'a Show,
    pub(super) audio: Audio,
    pub(super) class: RequestClass,
}

impl Reading<'_> {
    /// What `seat` says with its site `site`, with the episodes it
    /// noted within the hour as having nothing for taken out
    /// ([`crate::offer::noted`]).
    pub(super) async fn said(&self, seat: &Seated, site: SiteAccess) -> Facts {
        let cx = Cx {
            class: self.class,
            site,
        };
        let answer = seat
            .source
            .survey(&cx, &self.show.query, self.audio, self.show.ceiling)
            .await;
        // What a play found missing is not offered while its note
        // answers, whichever way the source was asked.
        crate::offer::noted::heeded(
            &self.state.cache_pool,
            seat.source.descriptor().id,
            &self.show.query,
            self.audio,
            Facts::of(&answer),
            crate::sources::facts::now(),
        )
    }

    /// Whether a viewer waits on this reading: a card's does not, and
    /// is read from what is kept, asking no site (the card's own check
    /// asked first, [`crate::offer::card::check`]).
    pub(super) fn waited_on(&self) -> bool {
        self.class != RequestClass::CardCheck
    }

    /// What every source has kept, with no site asked.
    pub(super) async fn kept(&self, seated: &[Seated]) -> Vec<SourceView> {
        let mut views = Vec::new();
        let addressed: Vec<&Seated> = seated.iter().filter(|seat| self.addresses(seat)).collect();
        for seat in &addressed {
            views.push(SourceView {
                standing: seat.standing,
                facts: self.said(seat, SiteAccess::Closed).await,
                pending: false,
            });
        }
        self.heed_embeds(&addressed, &mut views, false).await;
        views
    }

    /// `views`, what each of `addressed` says, with a yes from a
    /// source with a list of its own read against what the sources
    /// asked by number said ([`crate::offer::embeds::heeded`]), its
    /// site asked only when `asking` and it may be asked.
    pub(super) async fn heed_embeds(
        &self,
        addressed: &[&Seated],
        views: &mut [SourceView],
        asking: bool,
    ) {
        let open = asking && self.may_ask_a_listing(addressed);
        let cx = Cx {
            class: self.class,
            site: if open {
                SiteAccess::Open
            } else {
                SiteAccess::Closed
            },
        };
        crate::offer::embeds::heeded(
            &self.state.cache_pool,
            &cx,
            (&self.show.query, self.audio),
            addressed,
            views,
        )
        .await;
    }

    pub(super) fn addresses(&self, seat: &Seated) -> bool {
        seat.source
            .descriptor()
            .addressing
            .addresses(&self.show.query)
    }

    /// Whether the site of a source with a list of its own among
    /// `addressed` may be asked.
    fn may_ask_a_listing(&self, addressed: &[&Seated]) -> bool {
        addressed.iter().any(|seat| {
            seat.source.descriptor().addressing == Addressing::ByOwnListing && self.may_ask(seat)
        })
    }

    /// Whether `seat`'s site may be asked at all: a viewer waits, and
    /// the source can be asked.
    pub(super) fn may_ask(&self, seat: &Seated) -> bool {
        self.waited_on() && seat.standing == Standing::Usable
    }
}

#[cfg(test)]
#[path = "answer_reading_prop_test.rs"]
mod prop_tests;
