//! How a listing read again replaces the one kept, and how the rows
//! read settle the numbering past a recap listed mid-season. Pure.

use super::address::{host_of, numbered};
use super::{Alignment, Episode, Listing, Row};

impl Listing {
    /// This listing, read again, in place of `before`: what this read
    /// says, keeping only a settled numbering past the same extra.
    #[must_use]
    pub fn replacing(self, before: Option<&Self>) -> Self {
        let Some(before) = before else {
            return self;
        };
        let settled = matches!(
            before.alignment,
            Alignment::Aligned | Alignment::Misaligned { .. }
        ) && before.unconfirmed_point() == self.unconfirmed_point();
        Self {
            alignment: if settled {
                before.alignment.clone()
            } else {
                self.alignment.clone()
            },
            ..self
        }
    }

    /// Where the numbering was or is unconfirmed: the label of the
    /// first extra listed mid-season, and the numbered copy's key.
    /// Kept beside a settled answer so a listing read again past the
    /// same recap keeps the answer.
    fn unconfirmed_point(&self) -> Option<(String, String)> {
        let numbered = self.numbered()?;
        let recap = numbered.extras.iter().find(|extra| !extra.appended)?;
        Some((recap.label.clone(), numbered.key.clone()))
    }

    /// What `episode`, read for copy `key` and numbered `label` by the
    /// app, teaches: how the numbered address counts past an extra when
    /// `episode` is the numbered copy's one right after it.
    pub fn taught(&mut self, key: &str, label: &str, episode: &Episode) {
        // Only the numbered copy's rows say how its address counts.
        if self.numbered().is_none_or(|copy| copy.key != key) {
            return;
        }
        if let Alignment::Unconfirmed { after, slot, .. } = &self.alignment {
            if after == label && episode.slot == *slot {
                if let Some(settled) = settle(label, *slot, &episode.rows) {
                    self.alignment = settled;
                }
            }
        }
    }
}

impl Listing {
    /// Whether the numbered address `row` names counts the listing's
    /// rows as episodes, as far as the listing knows: every one, unless
    /// rows read past a recap listed mid-season showed it counting so
    /// on some hosts and in some audios, and then only on those.
    #[must_use]
    pub fn counts_by_row(&self, row: &Row) -> bool {
        let Alignment::Misaligned { by_row } = &self.alignment else {
            return true;
        };
        host_of(&row.embed_url)
            .is_some_and(|host| by_row.iter().any(|(h, m)| *h == host && *m == row.mode))
    }
}

/// How the numbered address counts past an extra, from the rows read
/// for the whole episode `label` right after it, at listing row
/// `slot`: by its row on each host and in each audio a row names it so
/// ([`Alignment::Misaligned`]), else by the episode's own number where
/// a row names it so, else neither.
pub(super) fn settle(label: &str, slot: u32, rows: &[Row]) -> Option<Alignment> {
    let own: u32 = label.parse().ok()?;
    if own == slot {
        return None;
    }
    let named = |at: u32| {
        rows.iter()
            .filter(move |row| numbered(&row.embed_url).is_some_and(|(_, n)| n == at))
    };
    let mut by_row: Vec<(String, String)> = Vec::new();
    for at in named(slot).filter_map(|row| Some((host_of(&row.embed_url)?, row.mode.clone()))) {
        if !by_row.contains(&at) {
            by_row.push(at);
        }
    }
    if !by_row.is_empty() {
        return Some(Alignment::Misaligned { by_row });
    }
    named(own).next().map(|_| Alignment::Aligned)
}
