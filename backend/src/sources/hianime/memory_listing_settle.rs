//! How a listing read again replaces the one kept, and how the rows
//! read settle the numbering past a recap listed mid-season. Pure.

use super::address::numbered;
use super::{Alignment, Episode, Listing, Row};

impl Listing {
    /// This listing, read again, in place of `before`: what this read
    /// says, keeping only a settled numbering past the same extra.
    #[must_use]
    pub fn replacing(self, before: Option<&Self>) -> Self {
        let Some(before) = before else {
            return self;
        };
        let settled = matches!(before.alignment, Alignment::Aligned | Alignment::Misaligned)
            && before.unconfirmed_point() == self.unconfirmed_point();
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

/// How the numbered address counts past an extra, from the rows read
/// for the whole episode `label` right after it, at listing row
/// `slot`: by the episode's own number, by its row, or neither.
pub(super) fn settle(label: &str, slot: u32, rows: &[Row]) -> Option<Alignment> {
    let own: u32 = label.parse().ok()?;
    rows.iter()
        .filter_map(|row| numbered(&row.embed_url))
        .find_map(|(_, episode)| {
            if episode == own && own != slot {
                Some(Alignment::Aligned)
            } else if episode == slot && own != slot {
                Some(Alignment::Misaligned)
            } else {
                None
            }
        })
}
