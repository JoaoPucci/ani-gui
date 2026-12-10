//! Which of two reads of a listing is kept: the newer, by when each
//! was heard. Pure.

use super::Listing;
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
}
