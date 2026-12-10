//! What a remembered listing answers: its numbered copy, the copy a
//! label names, where an extra's row is its address, and what is kept
//! of an extra's earlier number and gone guesses. Pure.

use super::{Alignment, Copy, Extra, Listing};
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

    /// The label `copy` lists episode `asked` under now: `asked` when
    /// a row of the copy is numbered so, failing that the episode an
    /// earlier version numbered `asked` ([`Self::former`]), as the
    /// released play falls back to a row's former tag. `None` when the
    /// copy lists neither. A number matches however it is spelled
    /// (`13.0` is `13`), as the released play matches a tag
    /// ([`crate::commands::play_native_episode::tag_matches`]); the
    /// label returned is the listing's own.
    #[must_use]
    pub fn listed_as(&self, copy: &Copy, asked: &str) -> Option<String> {
        use crate::commands::play_native_episode::tag_matches;
        let asked = asked.trim();
        if let Some((_, label)) = copy
            .listed
            .iter()
            .find(|(_, label)| tag_matches(label, asked))
        {
            return Some(label.clone());
        }
        self.formers
            .iter()
            .find(|(key, _, former)| *key == copy.key && tag_matches(former, asked))
            .map(|(_, label, _)| label.clone())
    }

    /// Whether `extra` of the numbered copy sits at the numbered
    /// address by its listing row: a numbering known to count extras
    /// as episodes, or an extra appended to a listing that has no
    /// extra before its last whole episode. Past an extra the numbered
    /// address skips, or may skip, a row is not an address.
    #[must_use]
    pub fn by_its_row(&self, extra: &Extra) -> bool {
        match self.alignment {
            Alignment::Misaligned { .. } => true,
            Alignment::Plain => extra.appended,
            Alignment::Aligned | Alignment::Unconfirmed { .. } => false,
        }
    }

    /// Whether extra `extra` of copy `key` is guessed at the numbered
    /// address by its row: an extra of the numbered copy whose row is
    /// its address ([`Self::by_its_row`]). The numbering is learned
    /// from the numbered copy's rows alone ([`Self::taught`]), so how
    /// another copy counts past an extra of its own is not known.
    #[must_use]
    pub fn guessed_by_its_row(&self, key: &str, extra: &Extra) -> bool {
        self.numbered().is_some_and(|copy| copy.key == key) && self.by_its_row(extra)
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
}

impl Copy {
    /// Whether the copy lists episode `label` at row `slot`: whether
    /// rows read for that row under that label are still the copy's
    /// rows of that episode. A label the listing no longer gives that
    /// row is another episode's, or none.
    #[must_use]
    pub fn lists_at(&self, slot: u32, label: &str) -> bool {
        self.listed.iter().any(|(s, l)| *s == slot && l == label)
    }
}
