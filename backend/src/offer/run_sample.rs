//! A dub play's part in the self-check (section 5.4): whether a source's
//! dub is judged as trusted on this install, and the sample a play
//! answers when the sampler takes it. Split from the walk for the
//! per-file complexity bar.

use super::{Seat, Walk};
use crate::sources::dub::{install, Sample};
use crate::sources::Served;

impl Walk<'_, '_> {
    /// Whether `seat`'s dub is judged as trusted in this play: as its
    /// descriptor declares, unless the self-check caught it on this
    /// install.
    pub(super) fn trusts(&self, seat: &Seat) -> bool {
        let descriptor = seat.source.descriptor();
        descriptor.trusts.dub_same_as_sub.is_trusted()
            && self
                .install
                .is_none_or(|dir| install::under_full_check(dir, descriptor.id).is_none())
    }

    /// The sample of step `i`'s file `served`, which plays: counted
    /// when it was a first unchecked play, and answered when the
    /// sampler takes it. Nothing with no record to count in.
    pub(super) fn sampled(&self, i: usize, served: &Served) -> Option<Sample> {
        let dir = self.install.filter(|_| self.firsts[i])?;
        let seat = self.seat(i);
        install::count(dir, seat.source.descriptor().id).then(|| Sample {
            source: std::sync::Arc::clone(&seat.source),
            show: self.asked.show.clone(),
            ask: self.asking(i, seat),
            spot: self.spot(i),
            served: served.clone(),
        })
    }
}
