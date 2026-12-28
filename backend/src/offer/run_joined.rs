//! Whether the file a play lets through holds the next episode too
//! ([`super::super::joined`]): split from the walk so each file stays
//! inside the complexity ratchet's per-file bar.
//!
//! Asked only of a file the length check took for a real long file,
//! and only once Kitsu's lengths say it is as long as its episode and
//! the next together: the next episode is then asked of the source
//! that served the file, one page within a source asked by number's
//! budget, under the play's own request class. A file the source
//! already keeps as joined asks nothing, and nor does one it was found
//! to have the next episode beside: that answer is kept too. A source
//! that answers it cannot say, as one with a list of its own always
//! does, keeps the join another switched-on source keeps for its file
//! at the episode when that file is as long. One that did not answer,
//! its site down or out of time, is asked again at the next play. A
//! file the check found near Kitsu's length, or found to be the wrong
//! one, holds nothing more, and any join kept for it is forgotten.

use super::super::joined::{holds_both, joined, Evidence, Join};
use super::{Served, Walk, GRACE};
use crate::sources::facts::ShowScope;
use crate::sources::joins;
use crate::sources::notes::Spot;

/// How long the source has to say whether it has the next episode: a
/// source asked by number's budget for one page.
const ASK_NEXT: std::time::Duration = super::super::plan::BY_NUMBER;

impl Walk<'_, '_> {
    /// The step whose file the play takes, from step `i`'s file
    /// `served`, and that file: past the length check and the subtitle
    /// rule, each file either takes checked for the next episode.
    ///
    /// In a play a viewer waits on, the file in hand, checked, is
    /// bettered for the viewer's subtitle language only until
    /// [`super::CAPTIONS_MARGIN`] before the play's minute: no search
    /// begins past it, a search still at work then ends there, a file
    /// it found still being checked included, and the file in hand
    /// plays. A play the app prepares has no margin: what it serves is
    /// kept for the viewer's click, which a file without the language
    /// would then be, so it keeps the minute's rule.
    pub(super) async fn taken(&mut self, i: usize, served: Served) -> (usize, Served) {
        let (i, served) = self.length_checked(i, served).await;
        self.joined_checked(i).await;
        let cut = (!self.asked.cx.class.paced()).then_some(self.cut);
        if cut.is_some_and(|cut| tokio::time::Instant::now() >= cut) {
            return (i, served);
        }
        let in_hand = served.clone();
        let bettered = async {
            let (taken, served) = self.captions_checked(i, served).await;
            // A file the subtitle rule took in its place is checked as
            // the one the length check took was.
            if taken != i {
                self.joined_checked(taken).await;
            }
            (taken, served)
        };
        let Some(cut) = cut else {
            return bettered.await;
        };
        tokio::time::timeout_at(cut, bettered)
            .await
            .unwrap_or_else(|_| {
                tracing::debug!("sources: the search for a subtitle language ran to the margin");
                (i, in_hand)
            })
    }

    /// Check step `i`'s file, the one the play takes, for the next
    /// episode, and keep or forget what is found.
    pub(super) async fn joined_checked(&mut self, i: usize) {
        let Some((judged, near)) = self.judged.filter(|(judged, _)| *judged == i) else {
            return;
        };
        let (Some(number), Some(spot)) = (self.numbered(judged), self.spot(judged)) else {
            return;
        };
        if near {
            self.unjoined(&spot);
            return;
        }
        let scope = ShowScope::new(spot.source, &spot.kitsu_id, spot.audio);
        if joins::covers(self.pool, &scope, number).is_some()
            || joins::held_alone(self.pool, &scope, number)
        {
            return;
        }
        let Some(next) = number.checked_add(1) else {
            return;
        };
        let Some(file_secs) = crate::sources::notes::read(self.pool, &spot).length() else {
            return;
        };
        let first_minutes = self.kitsu_minutes(judged);
        let second_minutes = self
            .asked
            .show
            .length_minutes(next)
            .map(std::num::NonZeroU32::get);
        let (Some(first), Some(second)) = (first_minutes, second_minutes) else {
            return;
        };
        // Only a file as long as both is worth the page that asks for
        // the next.
        if !holds_both(file_secs, first, second) {
            return;
        }
        let second_absent = match self.next_absent(judged, next).await {
            Next::Said(absent) => absent,
            // A source that cannot say holds what another source keeps
            // for a file as long; one that did not answer is asked again.
            Next::CannotSay => {
                if let Some(join) = self.kept_elsewhere(&spot, number, file_secs) {
                    joins::record(self.pool, &scope, join);
                }
                return;
            }
            Next::Unanswered => return,
        };
        if !second_absent {
            joins::note_alone(self.pool, &scope, number);
            return;
        }
        let evidence = Evidence {
            confirmed_long: true,
            file_secs,
            first_minutes,
            second_minutes,
            second_absent,
        };
        if joined(&evidence) {
            joins::record(self.pool, &scope, join(number, next, file_secs, first));
        }
    }

    /// Whether step `i`'s source says it has nothing at `next`, asked
    /// within [`ASK_NEXT`] and cut a second past it.
    async fn next_absent(&mut self, i: usize, next: u32) -> Next {
        let seat = self.seat(i).clone();
        let asking = seat.source.has_episode(
            &self.asked.cx,
            self.asked.show,
            self.asked.ask.audio,
            next,
            ASK_NEXT,
        );
        match tokio::time::timeout(ASK_NEXT + GRACE, asking).await {
            Ok(Ok(has)) => Next::Said(!has),
            Ok(Err(crate::sources::SourceError::Inconclusive)) => Next::CannotSay,
            _ => Next::Unanswered,
        }
    }

    /// The join another seated source than `spot`'s keeps for its file
    /// at `number`, when that file is as long as the one of `file_secs`
    /// seconds served ([`crate::offer::length_check::same`]): kept with
    /// this file's own length.
    fn kept_elsewhere(&self, spot: &Spot, number: u32, file_secs: f64) -> Option<Join> {
        self.seats
            .iter()
            .map(|seat| seat.source.descriptor().id)
            .filter(|id| *id != spot.source)
            .flat_map(|id| joins::kept(self.pool, &ShowScope::new(id, &spot.kitsu_id, spot.audio)))
            .find(|kept| {
                kept.first == number
                    && crate::offer::length_check::same(f64::from(kept.secs), file_secs)
            })
            .map(|kept| Join {
                secs: join(number, kept.last, file_secs, 0).secs,
                ..kept
            })
    }

    /// Forget any join `spot`'s source keeps for the file at its
    /// episode.
    pub(super) fn unjoined(&self, spot: &Spot) {
        let scope = ShowScope::new(spot.source, &spot.kitsu_id, spot.audio);
        joins::forget(self.pool, &scope, spot.episode);
    }
}

/// What a source answered of the episode after its file.
enum Next {
    /// That it has nothing there, or that it has it.
    Said(bool),
    /// That it cannot say, as a source with a list of its own never can.
    CannotSay,
    /// Nothing: its site failed, or it ran out of time.
    Unanswered,
}

/// The join of a file of `file_secs` seconds holding `first` and
/// `last`, whose first lasts `first_minutes` by Kitsu.
pub(super) fn join(first: u32, last: u32, file_secs: f64, first_minutes: u32) -> Join {
    // A measured length, kept to the whole second as notes keep it.
    #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
    let secs = file_secs.round().clamp(0.0, f64::from(u32::MAX)) as u32;
    Join {
        first,
        last,
        secs,
        split: first_minutes.saturating_mul(60),
    }
}
