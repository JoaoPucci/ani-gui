//! A dub play's judging of the files it is served (section 5.2), and
//! why a play served nothing, a dub found to be none among the
//! reasons: split from the walk for the per-file complexity bar.

use super::super::plan::{Plan, Skip, Which};
use super::{Asked, Seat, Unserved, Walk};
use crate::cache::SqlitePool;
use crate::sources::dub::{judge_trusting, kept, Judged, Judging};
use crate::sources::{Audio, Served};

impl Walk<'_, '_> {
    /// What a play does with `served`, step `i`'s file: taken as it is
    /// for a sub, and for a dub only once judged to hold one. A file
    /// that holds none is no answer, as a source without the episode
    /// gives none; the play remembers why.
    pub(super) async fn judged(&mut self, i: usize, served: Served) -> Option<Served> {
        if self.asked.ask.audio != Audio::Dub {
            return Some(served);
        }
        let seat = self.seat(i).clone();
        let ask = self.asking(i, &seat);
        let spot = self.spot(i);
        let judging = Judging {
            pool: self.pool,
            source: seat.source.as_ref(),
            // The step's own: a source walked with its site closed is
            // asked for its sub with its site closed too.
            cx: crate::sources::Cx {
                site: self.sites[i],
                ..self.asked.cx
            },
            show: self.asked.show,
            ask: &ask,
            spot: spot.as_ref(),
            now: self.now,
            reads: crate::sources::dub::READS,
        };
        let id = self.steps[i].source;
        let trusted = self.trusts(&seat).await;
        let judgment = self
            .watch
            .over(id, judge_trusting(&judging, &served, trusted))
            .await;
        self.firsts[i] = judgment.first_unchecked;
        match judgment.judged {
            Judged::Plays => Some(served),
            Judged::NotADub { sub_served } => {
                self.no_dub = Some(self.no_dub.unwrap_or(false) || sub_served);
                None
            }
        }
    }

    /// Why nothing was served: a source that might have served it did
    /// not, then a dub found to be none, then every source saying no.
    pub(super) fn unserved(&self) -> Unserved {
        match (self.not_now, self.no_dub) {
            (true, _) => Unserved::NotNow,
            (false, Some(sub_served)) => Unserved::NoDub { sub_served },
            (false, None) => Unserved::Unavailable,
        }
    }
}

/// Whether `plan` passed over a source for `asked`, a dub, because its
/// file was found to hold no dub: `Some` with whether a source was seen
/// serving the sub. `None` for a sub, and when no source was passed
/// over for that.
pub(super) fn passed_over(
    pool: &SqlitePool,
    seats: &[Seat],
    asked: &Asked<'_>,
    plan: &Plan,
) -> Option<bool> {
    if asked.ask.audio != Audio::Dub {
        return None;
    }
    let number = asked.ask.number()?;
    plan.steps
        .iter()
        // The numbered copy's notes are the ones the plan read.
        .filter(|step| step.skip == Some(Skip::KnownBad))
        .filter(|step| step.which == Which::Default || asked.ask.version.is_none())
        .filter_map(|step| {
            let seat = seats
                .iter()
                .find(|seat| seat.source.descriptor().id == step.source)?;
            let spot = seat.source.spot(asked.show, asked.ask.audio, number)?;
            kept::no_dub(pool, &spot)
        })
        .reduce(|a, b| a || b)
}
