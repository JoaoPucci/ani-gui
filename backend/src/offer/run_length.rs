//! The length check of the file a play is served (section 4.5): split
//! from the walk so each file stays inside the complexity ratchet's
//! per-file bar.

use super::super::length_check::{far, second, Second};
use super::Walk;
use crate::sources::counts::{self, Length};
use crate::sources::notes;
use crate::sources::Served;

/// How long a source has to measure a file: a request or two, held to
/// a source asked by number's budget.
const MEASURE: std::time::Duration = super::super::plan::BY_NUMBER;

impl Walk<'_, '_> {
    /// Kitsu's length in minutes of the file step `i` was asked for,
    /// when it asked for a numbered episode's numbered copy and Kitsu
    /// has one.
    pub(super) fn kitsu_minutes(&self, i: usize) -> Option<u32> {
        let number = self.numbered(i)?;
        self.asked
            .show
            .length_minutes(number)
            .map(std::num::NonZeroU32::get)
    }

    /// The length step `i`'s source noted of its file, if it did.
    fn kept_length(&self, i: usize) -> Option<f64> {
        self.spot(i)
            .and_then(|spot| notes::read(self.pool, &spot).length())
    }

    /// The length of `served`, step `i`'s file: as noted, else measured
    /// and noted.
    pub(super) async fn length(&mut self, i: usize, served: &Served) -> Option<f64> {
        if let Some(kept) = self.kept_length(i) {
            return Some(kept);
        }
        let measured = self.measured(i, served).await?;
        if let Some(spot) = self.spot(i) {
            notes::note_length(self.pool, &spot, measured);
        }
        Some(measured)
    }

    /// The length of `served`, step `i`'s file, measured by its source
    /// and noted nowhere.
    pub(super) async fn measured(&mut self, i: usize, served: &Served) -> Option<f64> {
        let seat = self.seat(i).clone();
        let id = self.steps[i].source;
        let cx = crate::sources::Cx {
            site: self.sites[i],
            ..self.asked.cx
        };
        let measuring = seat.source.measure(&cx, served);
        self.watch
            .over(id, tokio::time::timeout(MEASURE, measuring))
            .await
            .ok()
            .flatten()
    }

    /// The file a play gets once `first`, step `i`'s, has been checked
    /// against Kitsu's length: steps 1 to 6 of section 4.5.
    pub(super) async fn length_checked(&mut self, i: usize, first: Served) -> (usize, Served) {
        let id = self.steps[i].source;
        let Some(kitsu) = self.kitsu_minutes(i) else {
            if self.numbered(i).is_some() {
                counts::count(self.pool, id, Length::NoKitsuLength);
            }
            return (i, first);
        };
        let mine = self.length(i, &first).await;
        if mine.is_some_and(|secs| !far(secs, kitsu)) {
            counts::count(self.pool, id, Length::Near);
            self.judged = Some((i, true));
            return (i, first);
        }
        let which = self.steps[i].which;
        for j in (i + 1)..self.steps.len() {
            // Another source's file of the same copy: the source's own
            // step for it, when its file was taken as that copy, would
            // read this file's length back.
            if self.steps[j].which != which || self.steps[j].source == id {
                continue;
            }
            let kept = self.kept_length(j);
            if second(mine, kept, kitsu) == Second::Confirms {
                counts::count(self.pool, id, Length::FarConfirmed);
                self.judged = Some((i, false));
                return (i, first);
            }
            if kept.is_some_and(|secs| far(secs, kitsu)) {
                continue;
            }
            let Some(next) = self.served(j).await else {
                continue;
            };
            // Served in another copy than its step asked for, taken as
            // that copy or as a copy no step asks for: no measure of
            // this one.
            if self.steps[j].which != which || self.unnoted[j] {
                continue;
            }
            let theirs = self.length(j, &next).await;
            match second(mine, theirs, kitsu) {
                Second::Confirms => {
                    counts::count(self.pool, id, Length::FarConfirmed);
                    self.judged = Some((i, false));
                    return (i, first);
                }
                Second::Replaces => {
                    if mine.is_some() {
                        if let Some(spot) = self.spot(i) {
                            notes::note_bad(self.pool, &spot, self.now);
                            self.unjoined(&spot);
                        }
                        counts::count(self.pool, id, Length::FarLost);
                    }
                    // Measured near Kitsu's length: it holds its episode alone.
                    self.judged = Some((j, true));
                    return (j, next);
                }
                Second::SaysNothing => {}
            }
        }
        if mine.is_some() {
            counts::count(self.pool, id, Length::FarAlone);
        }
        (i, first)
    }
}
