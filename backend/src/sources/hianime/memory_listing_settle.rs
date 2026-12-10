//! What a remembered listing answers, and how what its rows teach
//! settles the numbering past a recap listed mid-season. Pure.

use super::address::numbered;
use super::{Alignment, Copy, Episode, Extra, Listing, Row};
use crate::commands::play_native_versions::VersionKind;

impl Listing {
    /// Whether every guessed address of extra `label` of copy `key`
    /// answered gone in `mode`.
    #[must_use]
    pub fn guesses_gone(&self, key: &str, label: &str, mode: &str) -> bool {
        self.gone
            .iter()
            .any(|(k, l, m)| k == key && l == label && m == mode)
    }

    /// The number an earlier version gave episode `label` of copy
    /// `key`, where it differs and no row carries it now.
    #[must_use]
    pub fn former(&self, key: &str, label: &str) -> Option<&str> {
        self.formers
            .iter()
            .find(|(k, l, _)| k == key && l == label)
            .map(|(_, _, former)| former.as_str())
    }

    /// Whether `extra` of the numbered copy sits at the numbered
    /// address by its listing row: a numbering known to count extras
    /// as episodes, or an extra appended to a listing that has no
    /// extra before its last whole episode. Past an extra the numbered
    /// address skips, or may skip, a row is not an address.
    #[must_use]
    pub fn by_its_row(&self, extra: &Extra) -> bool {
        match self.alignment {
            Alignment::Misaligned => true,
            Alignment::Plain => extra.appended,
            Alignment::Aligned | Alignment::Unconfirmed { .. } => false,
        }
    }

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

    /// The numbered copy: the only one of a show listed once, else the
    /// standard copy.
    #[must_use]
    pub fn numbered(&self) -> Option<&Copy> {
        if let [only] = self.copies.as_slice() {
            return Some(only);
        }
        self.copies
            .iter()
            .find(|copy| copy.label.as_deref() == Some(VersionKind::Standard.as_str()))
    }

    /// The copy `label` names, the numbered one for `None`.
    #[must_use]
    pub fn copy(&self, label: Option<&str>) -> Option<&Copy> {
        match label {
            None => self.numbered(),
            Some(label) => self
                .copies
                .iter()
                .find(|copy| copy.label.as_deref() == Some(label))
                .or_else(|| self.numbered().filter(|_| self.copies.len() == 1)),
        }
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
