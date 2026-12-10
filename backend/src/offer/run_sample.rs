//! A dub play's part in the self-check (section 5.4): whether a
//! source's dub is judged as trusted on this install, and the sample an
//! unchecked play answers, for the sampler to count once it is watched.
//! Split from the walk for the per-file complexity bar.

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
            self.install.dir.map(std::path::Path::to_path_buf),
        );
        async move {
            match dir {
                _ if !declared => false,
                None => true,
                Some(dir) => install::under_full_check_in_turn(dir, id).await.is_none(),
            }
        }
    }

    /// The sample of step `i`'s file `served`, which plays, in a play
    /// the self-check may sample, when the file plays unchecked and was
    /// never counted: the self-check counts it once a player is served
    /// its session (`commands::play_sources_dub_check`).
    pub(super) fn sampled(&self, i: usize, served: &Served) -> Option<Sample> {
        if !(self.install.sampling && self.unchecked[i]) {
            return None;
        }
        let seat = self.seat(i);
        let sample = Sample {
            source: std::sync::Arc::clone(&seat.source),
            show: self.asked.show.clone(),
            ask: self.asking(i, seat),
            spot: self.spot(i),
            served: served.clone(),
            site: self.sites[i],
        };
        (!sample.counted(self.pool)).then_some(sample)
    }
}

/// What a walk does with the self-check's record: read it from `dir`,
/// so a source the self-check caught is checked, and, when `sampling`,
/// answer the play's sample.
#[derive(Clone, Copy)]
pub(super) struct Install<'a> {
    /// The state directory the record is in; none for no record.
    pub(super) dir: Option<&'a std::path::Path>,
    /// Whether the play may be sampled: the player's play.
    pub(super) sampling: bool,
}

impl<'a> Install<'a> {
    /// No record: every source's trust as declared, nothing sampled.
    pub(super) const NONE: Self = Self {
        dir: None,
        sampling: false,
    };

    /// The record in `dir` read, nothing sampled.
    pub(super) const fn reading(dir: &'a std::path::Path) -> Self {
        Self {
            dir: Some(dir),
            sampling: false,
        }
    }

    /// The record in `dir` read, and the play sampled.
    pub(super) const fn sampling(dir: &'a std::path::Path) -> Self {
        Self {
            dir: Some(dir),
            sampling: true,
        }
    }
}
