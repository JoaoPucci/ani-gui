//! A dub play's part in the self-check (section 5.4): whether a source's
//! dub is judged as trusted on this install, and the sample a first
//! unchecked play answers, for the sampler to count once it is watched. Split from the walk for the
//! per-file complexity bar.

use super::{Seat, Walk};
use crate::sources::dub::{install, Sample};
use crate::sources::Served;

impl Walk<'_, '_> {
    /// Whether `seat`'s dub is judged as trusted in this play: as its
    /// descriptor declares, unless the self-check caught it on this
    /// install.
    /// The record is read off the runtime's threads, and nothing of the
    /// walk is held while it is.
    pub(super) fn trusts(&self, seat: &Seat) -> impl std::future::Future<Output = bool> + Send {
        let descriptor = seat.source.descriptor();
        let declared = descriptor.trusts.dub_same_as_sub.is_trusted();
        let (id, dir) = (
            descriptor.id,
            self.install.map(std::path::Path::to_path_buf),
        );
        async move {
            match dir {
                _ if !declared => false,
                None => true,
                Some(dir) => install::under_full_check_in_turn(dir, id).await.is_none(),
            }
        }
    }

    /// The sample of step `i`'s file `served`, which plays, when it is a
    /// first unchecked play: the self-check may take it once a player
    /// is served its session, and counts it only then
    /// (`commands::play_sources_dub_check`). Nothing with no install to
    /// count on. Nothing is read or written here.
    pub(super) fn sampled(&self, i: usize, served: &Served) -> Option<Sample> {
        self.install.filter(|_| self.firsts[i])?;
        let seat = self.seat(i);
        Some(Sample {
            source: std::sync::Arc::clone(&seat.source),
            show: self.asked.show.clone(),
            ask: self.asking(i, seat),
            spot: self.spot(i),
            served: served.clone(),
            site: self.sites[i],
        })
    }
}
