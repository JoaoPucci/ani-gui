//! Which of two reads of a listing is kept: the newer, by when each
//! was heard. Pure.

use super::{Episode, Listing};
use crate::commands::listing_tags::Hearing;

impl Listing {
    /// The listing to keep when this one, read as `heard` says, is read
    /// over `before`, the one kept: `None` when it was heard wholly
    /// before that one, which is the newer and stays
    /// (`Hearing::kept_over`); otherwise this one, keeping a settled
    /// numbering past the same recap ([`Self::replacing`]), with the
    /// hearing to keep beside it.
    #[must_use]
    pub fn over(self, heard: Option<Hearing>, before: Option<&Self>) -> Option<Self> {
        let stored = before.and_then(|kept| kept.heard);
        let heard = match heard {
            Some(new) => Some(new.kept_over(stored)?),
            None => None,
        };
        Some(Self {
            heard,
            ..self.replacing(before)
        })
    }

    /// Whether rows read as `episode` for copy `key`'s episode `label`
    /// are kept in this listing's memory, `current` when the read they
    /// came with is the listing kept. A read older than the listing
    /// kept ([`Self::over`]) gave each episode its row by its own,
    /// older listing: its rows are kept only for an episode this
    /// listing still gives that row, and finding none deletes nothing,
    /// since it is older than what is kept.
    #[must_use]
    pub fn takes_rows(&self, current: bool, key: &str, label: &str, episode: &Episode) -> bool {
        current
            || (!episode.rows.is_empty()
                && self
                    .copies
                    .iter()
                    .any(|copy| copy.key == key && copy.lists_at(episode.slot, label)))
    }
}
