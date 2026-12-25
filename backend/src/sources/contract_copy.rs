//! The copy an answer was served in, read against the copy its ask
//! named. Split from [`super`] for the per-file complexity bar.

#[cfg(test)]
use super::ListedRow;
use super::Served;
use crate::commands::play_native_versions::VersionKind;

/// The copy an answer was served in, held against the copy its ask
/// named.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CopyServed {
    /// The copy the ask named.
    Named,
    /// The numbered copy: the one a source asked by number serves, the
    /// one of a show listed once, or the standard copy of a show listed
    /// in several.
    Numbered,
    /// Another copy: neither the one named nor the numbered one.
    Other,
}

impl Served {
    /// The copy this answer was served in, for an ask naming the copy
    /// `named` (`None` for one naming none).
    #[must_use]
    pub fn copy_served(&self, named: Option<&str>) -> CopyServed {
        match self.listed.as_ref().and_then(|row| row.copy) {
            Some(kind) if named == Some(kind.as_str()) => CopyServed::Named,
            None | Some(VersionKind::Standard) => CopyServed::Numbered,
            Some(_) => CopyServed::Other,
        }
    }
}

#[cfg(test)]
impl Served {
    /// This file, served as the copy labelled `label` of a show listed
    /// in several.
    pub(crate) fn in_copy(self, label: &str) -> Self {
        let copy = [VersionKind::Standard, VersionKind::Uncensored]
            .into_iter()
            .find(|kind| kind.as_str() == label);
        Self {
            listed: Some(ListedRow {
                title: String::new(),
                episode: String::new(),
                former: None,
                unverified: false,
                copy,
            }),
            ..self
        }
    }
}
